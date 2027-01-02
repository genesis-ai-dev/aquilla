import { defineNamespace, plural } from "./types"

/**
 * `importExport` namespace — registered up front by the swarm orchestrator so parallel
 * agents fill only this file and never contend on the `messages/en.ts` barrel.
 *
 * Every key here MUST be prefixed `importExport.` — the namespace's name is derived
 * from its first key, not from the filename.
 */
export const importExport = defineNamespace({
  keys: {
    "importExport.mediaPreview.embedded": "Embedded captions {number}",
    "importExport.mediaPreview.embeddedLanguage": "Embedded captions {number} ({language})",
    "importExport.captionTrack.attach": "Attach captions",
    "importExport.captionTrack.title": "Attach captions to {name}",
    "importExport.captionTrack.file": "Caption file",
    "importExport.captionTrack.invalidFile": "Choose a VTT, SRT, or SBV caption file.",
    // AQU-1566: on a linked video with no rows the same dialog adds the
    // captions as the file's own rows, so it asks for no track.
    "importExport.captionTrack.rowsDescription":
      "These captions become this file's rows, ready to translate. Check their " +
      "wording and timing first.",
    "importExport.captionTrack.addAsRows": "Add captions as rows",
    "importExport.captionTrack.rowsExist": "Someone already added rows to this file. They're showing now.",
    "importExport.captionTrack.rowsFailed": "Couldn't add these captions as rows. Try again.",
    // Sam, Dec 11: Attach captions (a timeline-only caption track) is retired
    // for References. A caption file comes in as its own file, beside the open
    // one, and is linked to it as a reference.
    "importExport.captionReference.menu": "Add captions as a reference…",
    "importExport.captionReference.title": "Add captions as a reference to {name}",
    "importExport.captionReference.description":
      "The caption file comes in as its own file, in the same folder as {name}, and is linked to it as a reference.",
    "importExport.captionReference.add": "Add as a reference",
    "importExport.captionReference.failed": "Couldn't add these captions as a reference. Try again.",
    "importExport.mediaPreview.title": "Import {name}",
    "importExport.mediaPreview.description": "Review wording and timing before importing. Your original files are preserved.",
    "importExport.mediaPreview.textSource": "Text source",
    "importExport.mediaPreview.automatic": "Transcribe audio",
    "importExport.mediaPreview.automaticHint": "Split the audio at pauses. You can choose automatic transcription after import.",
    // Sam's D2 (2026-10-05): a compact list, one line per caption, edited in
    // place. The times are typed the way the list shows them (`1:02.5`).
    "importExport.mediaPreview.captionCount": plural({ one: "{count} caption", other: "{count} captions" }),
    "importExport.mediaPreview.needsAttention": plural({ one: "{count} needs attention", other: "{count} need attention" }),
    "importExport.mediaPreview.listLabel": "Captions to import",
    "importExport.mediaPreview.noWording": "No wording",
    "importExport.mediaPreview.edit": "Edit caption {number}",
    "importExport.mediaPreview.wording": "Caption {number} wording",
    "importExport.mediaPreview.start": "Caption {number} start",
    "importExport.mediaPreview.end": "Caption {number} end",
    "importExport.mediaPreview.remove": "Remove caption {number}",
    "importExport.mediaPreview.confidence": "Alignment confidence: {percent}%",
    "importExport.mediaPreview.empty": "Choose a text source with at least one segment.",
    "importExport.mediaPreview.continue": "Continue import",
    "importExport.scriptAlignment.title": "Align script to {name}",
    "importExport.scriptAlignment.description": "Paragraph breaks define segments. Review wording and timings before saving.",
    "importExport.scriptAlignment.script": "Script",
    "importExport.scriptAlignment.file": "Script file",
    "importExport.scriptAlignment.fileLimit": "Choose a UTF-8 script with at most 200,000 characters.",
    "importExport.scriptAlignment.trackNameDefault": "Aligned script",
    "importExport.scriptAlignment.trackName": "Track name",
    "importExport.scriptAlignment.destination": "Destination track",
    "importExport.scriptAlignment.newTrack": "New track",
    "importExport.scriptAlignment.overwrite": plural({ one: "{count} segment in this track will be overwritten.", other: "{count} segments in this track will be overwritten." }),
    "importExport.scriptAlignment.align": "Align script",
    "importExport.scriptAlignment.aligning": "Aligning script…",
    "importExport.scriptAlignment.use": "Use aligned segments",
    "importExport.scriptAlignment.wording": "Segment {number} wording",
    "importExport.scriptAlignment.start": "Segment {number} start (seconds)",
    "importExport.scriptAlignment.end": "Segment {number} end (seconds)",
    "importExport.scriptAlignment.coverage": "Initial word match: {percent}%",
    "importExport.scriptAlignment.review": "I reviewed segment {number}",
    "importExport.scriptAlignment.invalid": "Enter wording and valid timings within the media.",
    "importExport.scriptAlignment.empty": "The alignment returned no segments.",
    "importExport.scriptAlignment.retry": "Edit script",
    "importExport.scriptAlignment.listen": "Listen to segment {number}",
    // — Import result panel (post-import report; also copied to the clipboard
    //   as plain text, so a couple of these keys render outside any markup) —
    "importExport.result.reportImportedCount": plural({
      one: "{count} item imported",
      other: "{count} items imported",
    }),
    "importExport.result.reportSkippedCount": plural({
      one: "{count} item skipped",
      other: "{count} items skipped",
    }),
    "importExport.result.reportHeader": "Import complete: {imported}, {skipped}.",
    "importExport.result.reportSkippedListLabel": "Skipped items:",
    "importExport.result.summaryImported": plural({
      one: "{count} item imported successfully;",
      other: "{count} items imported successfully;",
    }),
    "importExport.result.summarySkipped": "{count} could not be imported.",
    "importExport.result.summaryReviewHint": "Review the list below and copy it before closing.",
    "importExport.result.closing": "Closing…",

    // — Direction panel (post-import prompt to confirm source/target language) —
    "importExport.direction.intro":
      "We detected the source language from the imported project. Please confirm the " +
      "source and set the target language so back-translation and QA rules work correctly.",
    "importExport.direction.sourcePlaceholder": "e.g. English, arb, hbo",
    "importExport.direction.targetLabel": "Target language",
    "importExport.direction.targetPlaceholder": "e.g. Spanish, fra, swh",
    "importExport.direction.changeLaterHint": "You can change these later in {path}.",
    "importExport.direction.settingsBreadcrumb": "Project settings → Project info",
    "importExport.direction.setting": "Setting…",
    "importExport.direction.setDirection": "Set direction",

    // — Shared across format panels —
    "importExport.action.importing": "Importing…",
    "importExport.errors.importFailed": "Import failed",

    // — Google Drive import panel (AQU-823) —
    "importExport.googleDrive.notConfigured":
      "Google Drive import isn't configured on this site. Ask an administrator to enable it.",
    "importExport.googleDrive.description":
      "Pick files or a whole folder from your Google Drive. Only the items you pick are shared with Aquilla. Google Docs import as DOCX.",
    "importExport.googleDrive.waiting": "Waiting for Google…",
    "importExport.googleDrive.chooseButton": "Choose from Google Drive",
    "importExport.googleDrive.willImportCount": "Will import ({count})",
    "importExport.googleDrive.skippedCount": "Skipped ({count})",
    "importExport.googleDrive.importButton": plural({
      one: "Import {count} file",
      other: "Import {count} files",
    }),
    "importExport.googleDrive.downloadingProgress": "Downloading {done}/{total} from Google Drive…",
    "importExport.driveFolderSync.heading": "Keep a Drive folder in sync",
    "importExport.driveFolderSync.description":
      "Share a folder with {email} (Viewer is enough), then paste its link. Aquilla checks the folder every few seconds. " +
      "New Word files and Google Docs become files here, and edits update the source text. Translations stay on their paragraphs.",
    "importExport.driveFolderSync.notConfigured":
      "Drive folder sync isn't configured on this server (no Google service account).",
    "importExport.driveFolderSync.folderPlaceholder": "Google Drive folder link",
    "importExport.driveFolderSync.linkButton": "Link folder",
    "importExport.driveFolderSync.linkSummary": plural({
      one: "{count} file · linked by {user} · last checked {when}",
      other: "{count} files · linked by {user} · last checked {when}",
    }),
    "importExport.driveFolderSync.syncNow": "Sync now",
    "importExport.driveFolderSync.unlink": "Unlink",
    "importExport.driveFolderSync.passResult": "Checked: {created} new, {revised} updated.",

    // — Macula Hebrew/Greek panel —
    "importExport.macula.description":
      "Upload a Macula TSV file obtained from {link}. Each TSV file represents one " +
      "biblical book. The Hebrew and Greek word-level morphology (lemma, morph code, " +
      "Strong's) will be preserved alongside the verse text.",
    "importExport.macula.linkText": "Clear Bible's Macula project",
    "importExport.macula.chooseFile": "Choose Macula TSV file",
    "importExport.macula.parsing": "Parsing verse data…",
    "importExport.macula.uploadingCells": plural(
      { one: "Uploading: {enqueued} / {total} cell", other: "Uploading: {enqueued} / {total} cells" },
      "total",
    ),

    // — Translation Notes (TN) panel —
    "importExport.tn.description":
      "Upload an {link} TSV file. Each row becomes a note cell; notes appear in a " +
      "sidebar when you focus a translation cell at the matching verse reference.",
    "importExport.tn.linkText": "unfoldingWord-style Translation Notes",
    "importExport.tn.chooseFile": "Choose Translation Notes TSV",
    "importExport.tn.parsing": "Parsing translation notes…",
    "importExport.tn.uploadingNotes": plural(
      { one: "Uploading: {enqueued} / {total} note", other: "Uploading: {enqueued} / {total} notes" },
      "total",
    ),
    "importExport.tn.rowsSkipped": plural({
      one: "{count} row skipped (missing canonical reference)",
      other: "{count} rows skipped (missing canonical reference)",
    }),

    // — Open Bible Stories (OBS) panel —
    "importExport.obs.description":
      "Narrative stories with reference images, from {link}. 50 stories are imported " +
      "as one source file; each frame becomes a cell carrying its reference image.",
    "importExport.obs.downloading": "Downloading stories… {progress}",
    "importExport.obs.parsingFrames": "Parsing frames…",
    "importExport.obs.uploadingFrames": "Uploading frames: {enqueued} / {total}",
    "importExport.obs.uploadingToProject": "Uploading to project…",
    "importExport.obs.downloadAndImport": "Download & import",

    // — SDBH Hebrew lexicon panel —
    "importExport.sdbh.description":
      "Import the UBS MARBLE {dictName}. Choose the master edition (usually " +
      "{masterFile}) as the source; optionally add a localized edition (e.g. " +
      "{localizedFile}) to pre-fill the target column with the translation so far. " +
      "Entries import one file per Hebrew letter plus a semantic-domain label file; " +
      "each sense groups as one paragraph with a cell per definition, gloss list, and comment.",
    "importExport.sdbh.dictionaryName": "Semantic Dictionary of Biblical Hebrew",
    "importExport.sdbh.chooseMaster": "Choose master edition (SDBH-en.JSON)",
    "importExport.sdbh.chooseLocalized": "Choose localized edition (optional)",
    "importExport.sdbh.parsingLexicon": "Parsing lexicon…",
    "importExport.sdbh.uploadingSource": "Uploading source",
    "importExport.sdbh.prefillingTranslations": "Pre-filling translations",
    "importExport.sdbh.fileProgress": "file {index} / {count}",
    "importExport.sdbh.cellsProgress": "{enqueued} / {total} cells",
    "importExport.sdbh.notImported.title": "Some reference lists will not be imported",
    "importExport.sdbh.notImported.body": plural({
      one:
        "{count} contextual meaning lists more than {max} verse references. Its reference list is " +
        "too large to store on the cell, so the cell will be marked “Not imported” for that field.",
      other:
        "{count} contextual meanings list more than {max} verse references. Their reference lists " +
        "are too large to store on the cells, so those cells will be marked “Not imported” for that field.",
    }),
    "importExport.sdbh.notImported.exportNote":
      "The lexicon text itself imports in full. Exports rebuild from the preserved edition file, " +
      "so the original reference data is unchanged.",
    "importExport.sdbh.notImported.item": "{lemma} — {count} references",
    "importExport.sdbh.notImported.more": "+{count} more",
    "importExport.sdbh.notImported.cancel": "Cancel import",
    "importExport.sdbh.notImported.proceed": "Import anyway",

    // — Biblica Study Bible Notes (IDML) panel —
    "importExport.biblica.description":
      "Upload the InDesign (.idml) package for a Biblica study Bible. Only the study " +
      "notes are imported — the Bible text is skipped, because it comes from the " +
      "published scripture files rather than being retyped here. Each note keeps its " +
      "InDesign formatting locked, and the notes carry the book and chapter range they " +
      "belong to so they stay in step with the passage. Lists that InDesign holds in a " +
      "single paragraph — cross-references, glossaries, outlines — always arrive as one " +
      "cell per line. Optionally, longer note blocks can also be split into one cell per " +
      "sentence; export puts each block back together as InDesign set it. The study " +
      "Bible's front and back matter — contents, “how to use”, the Bible Dictionary, " +
      "the timelines, the maps, the cover — imports here too: those volumes hold no " +
      "Bible text, so all of their text is imported, grouped by their headings.",
    "importExport.biblica.descriptionTreasureHunt":
      "Upload the InDesign (.idml) package for a Treasure Hunt Bible volume. " +
      "Everything set around the Bible text is imported — the fact and hunt blocks, " +
      "the book introductions, and the front matter — while the Bible text itself is " +
      "skipped, because it comes from the published scripture files rather than being " +
      "retyped here. Each note keeps its InDesign formatting locked, and the facts and " +
      "hunts carry the book and chapter they belong to so they stay in step with the " +
      "passage. Lists that InDesign holds in a single paragraph — hunt steps, fact " +
      "bullets, contents entries — always arrive as one cell per line. Optionally, " +
      "longer blocks can also be split into one cell per sentence; export puts each " +
      "block back together as InDesign set it.",
    "importExport.biblica.descriptionReach4Life":
      "Upload the InDesign (.idml) package for a Reach 4 Life section or scripture " +
      "volume. The workbook around the Bible text is imported — the lessons and " +
      "journeys, the hot topics, the book introductions, and the front and back " +
      "matter — while the continuous Bible text is skipped, because it comes from the " +
      "published scripture files rather than being retyped here. Verses quoted inside " +
      "a lesson stay with the lesson. Each cell keeps its InDesign formatting locked " +
      "and carries the section it belongs to, so the workbook stays navigable. Lists " +
      "that InDesign holds in a single paragraph — contents entries, journey steps, " +
      "bullet advice — always arrive as one cell per line. Optionally, longer " +
      "paragraphs can also be split into one cell per sentence; export puts each one " +
      "back together as InDesign set it.",
    "importExport.biblica.descriptionEbl":
      "Upload the InDesign (.idml) package for an Equipping Biblical Leaders " +
      "facilitator or participant guide. Every text-bearing paragraph is imported — " +
      "the guide is written material throughout rather than a Bible with notes around " +
      "it — and each cell keeps its InDesign formatting locked. The guide's own " +
      "headings become the file's sections, so the navigator moves a topic or a lesson " +
      "at a time. Lists that InDesign holds in a single paragraph — objectives, " +
      "materials, contents entries — always arrive as one cell per line. Optionally, " +
      "longer paragraphs can also be split into one cell per sentence; export puts " +
      "each one back together as InDesign set it.",
    "importExport.biblica.chooseFile": "Choose study Bible IDML file",
    "importExport.biblica.chooseFileTreasureHunt": "Choose Treasure Hunt IDML file",
    "importExport.biblica.chooseFileReach4Life": "Choose Reach 4 Life IDML file",
    "importExport.biblica.chooseFileEbl": "Choose EBL IDML file",
    "importExport.biblica.editionQuestion": "Which Biblica title is this?",
    "importExport.biblica.editionQuestionHint":
      "Each title uses its own InDesign template, and nothing in the package says " +
      "which one it is. Tick at most one. Leave all three unticked to read the " +
      "package as Biblica Study Bible notes.",
    "importExport.biblica.treasureHuntLabel": "This is a Treasure Hunt Bible file",
    "importExport.biblica.treasureHuntHint":
      "The Treasure Hunt Bible uses a different InDesign template. Tick this to " +
      "import its facts, hunts, book introductions and front matter instead of " +
      "looking for study notes.",
    "importExport.biblica.reach4lifeLabel": "This is a Reach 4 Life file",
    "importExport.biblica.reach4lifeHint":
      "Reach 4 Life uses a third InDesign template. Tick this to import its " +
      "lessons, journeys, hot topics, book introductions and front matter instead " +
      "of looking for study notes.",
    "importExport.biblica.eblLabel": "This is an EBL file",
    "importExport.biblica.eblHint":
      "Equipping Biblical Leaders guides use a fourth InDesign template. Tick this " +
      "to import the whole guide, split into sections by its own topic and lesson " +
      "headings, instead of looking for study notes.",
    "importExport.biblica.splitSentencesLabel": "Split long notes into one cell per sentence",
    "importExport.biblica.splitSentencesHint":
      "Leave unchecked to import each note line as one larger cell. Lists still split per line either way.",
    "importExport.biblica.readingPackage": "Reading the InDesign package…",
    "importExport.biblica.readingPackageWithProgress": "Reading the InDesign package… ({completed} / {total})",
    "importExport.biblica.paragraphsSkipped": plural({
      one: "{count} scripture paragraph skipped.",
      other: "{count} scripture paragraphs skipped.",
    }),

    // — Bible Swap (Biblica Study Bible / Treasure Hunt export) —
    "importExport.bibleSwap.legend": "Bible Swap (optional)",
    "importExport.bibleSwap.intro":
      "Round-trip exports your translated notes into the original Biblica IDML. " +
      "Optionally add a translated Bible file to also replace English verse text with matching " +
      "scripture, so notes and Bible text ship in one file. Leave the mode on notes only to export notes only.",
    "importExport.bibleSwap.modeLegend": "Replacement mode",
    "importExport.bibleSwap.modeGroupAriaLabel": "Bible Swap replacement mode",
    "importExport.bibleSwap.modeNone": "No swap (notes only)",
    "importExport.bibleSwap.modeSurgical": "Surgical",
    "importExport.bibleSwap.modeSurgicalDescription":
      "Use when compatibility analysis is very high (nearly 100%). Replaces verse text only and keeps " +
      "the Study Bible's paragraph styles, character styles, and layout.",
    "importExport.bibleSwap.modeStructure": "Structure",
    "importExport.bibleSwap.modeStructureDescription":
      "Use when compatibility analysis is lower. Replaces chapter text blocks with the Bible file's " +
      "paragraph XML so poetry tabs, indents, and line breaks follow the target language.",
    "importExport.bibleSwap.languageLegend": "Bible language",
    "importExport.bibleSwap.languageAriaLabel": "Bible Swap language",
    "importExport.bibleSwap.fileLegend": "Translated Bible file",
    "importExport.bibleSwap.chooseBible": "Select Bible IDML…",
    "importExport.bibleSwap.fileHint":
      "Select a Bible-only IDML file that matches the Biblica file you are exporting.",
    "importExport.bibleSwap.removeBible": "Remove Bible file",
    "importExport.bibleSwap.missingBible": "Choose a Bible IDML file, or set the mode to notes only.",
    "importExport.bibleSwap.whatGetsSwapped": "What gets swapped?",
    "importExport.bibleSwap.swappedItem": "Swapped: numbered Bible verse text inside each chapter.",
    "importExport.bibleSwap.notSwappedItem":
      "Not swapped: book introductions, study notes, footnotes, section headings, chapter labels, and the table of contents.",
    "importExport.bibleSwap.psalmsItem":
      "Psalms: English superscriptions are kept; verse text is swapped from verse 1. Surgical mode can " +
      "insert extra verses when the Bible has a subheader offset (e.g. French).",
    "importExport.bibleSwap.analyzing": "Analyzing Bible file compatibility…",
    "importExport.bibleSwap.analyzingPercent": "{percent}%",
    "importExport.bibleSwap.analyzeFailed": "Compatibility analysis failed: {reason}",
    "importExport.bibleSwap.compatibilityLegend": "Compatibility",
    "importExport.bibleSwap.booksMatched": "{found} of {expected} books",
    "importExport.bibleSwap.chaptersMatched": "{found} of {expected} chapters",
    "importExport.bibleSwap.versesMatched": "{found} of {expected} verses",
    "importExport.bibleSwap.projectedMatch": "Projected verse match: {percent}%",
    "importExport.bibleSwap.planSummary":
      "Plan: {mapped} mapped, {removed} removed, {inserted} inserted.",
    "importExport.bibleSwap.psalmsNote":
      "This export includes Psalms — verse numbering may shift where the Bible sets the superscription as verse 1.",
    "importExport.bibleSwap.worstBooks": "Largest mismatches",
    "importExport.bibleSwap.bookMismatch": "{book}: {missing} missing, {extra} extra",
    "importExport.bibleSwap.status.swapping": "Replacing Bible verse text…",
    "importExport.bibleSwap.status.done":
      "Downloaded {fileName} — replaced {count} verses across {stories} story file(s).",
    "importExport.bibleSwap.status.failed":
      "Bible Swap failed; exported notes-only IDML instead. Reason: {reason}",

    // — Door43 (DCS) panel —
    "importExport.dcs.importingResource": "Importing {resource}{ref}…",
    "importExport.dcs.genericResource": "resource",
    "importExport.dcs.filesProgress": "{uploaded} / {total} files",
    "importExport.dcs.fetchingAndParsing": "Fetching & parsing from Door43…",
    "importExport.dcs.importComplete": "Import complete",
    "importExport.dcs.pinnedToRelease": "Pinned to release {ref}",
    "importExport.dcs.couldNotPin":
      "Imported, but couldn't pin the release — you may lack maintainer rights on this project.",

    // — Import landing screen (format picker) —
    "importExport.landing.intro": "Choose the format that matches your files.",
    "importExport.landing.popularSection": "Most popular",
    "importExport.landing.specializedSection": "Specialized",
    "importExport.landing.filterPlaceholder": "Filter importers…",
    "importExport.landing.filterAriaLabel": "Filter specialized importers",
    "importExport.landing.noMatches": "No importer matches “{filter}”.",
    "importExport.landing.badgeSoon": "Soon",
    "importExport.landing.badgeBeta": "Beta",
    "importExport.landing.comingSoonTooltip": "Coming soon — {title} import is planned for a future release",

    "importExport.landing.upload.title": "Upload files",
    "importExport.landing.upload.description":
      "USFM, DOCX, PPTX, IDML, TXT, subtitles, spreadsheets, audio/video, or a Paratext project.",
    "importExport.landing.ebible.title": "eBible corpus",
    "importExport.landing.ebible.hint": "public library",
    "importExport.landing.ebible.description": "Bible translations with open licenses. Import them with no download.",
    "importExport.landing.helloao.title": "Bible API",
    "importExport.landing.helloao.hint": "helloao.org",
    "importExport.landing.helloao.description":
      "1,000+ translations — the whole Bible, one testament, or just the books you pick.",
    "importExport.landing.spreadsheet.title": "Spreadsheet",
    "importExport.landing.spreadsheet.hint": "CSV / XLSX",
    "importExport.landing.spreadsheet.description": "Map which columns are source, target, label, cast, or timestamp.",

    // — JSON key picker (AQU-525) —
    "importExport.jsonKeys.title": "Choose which keys to translate",
    "importExport.jsonKeys.description":
      "Tick the values in {fileName} that hold translatable text. Everything you leave " +
      "unticked stays in the file and is written back unchanged when you export.",
    "importExport.jsonKeys.selectAll": "Select all keys",
    "importExport.jsonKeys.rootGroup": "Top level",
    "importExport.jsonKeys.groupCount": "{selected} of {total}",
    "importExport.jsonKeys.selectedCount": "{selected} of {total} strings selected",
    "importExport.jsonKeys.moreInKey": plural({
      one: "+{count} more string in this key",
      other: "+{count} more strings in this key",
    }),
    "importExport.jsonKeys.confirm": "Import selected keys",
    "importExport.jsonKeys.reading": "Reading the JSON file…",
    "importExport.jsonKeys.noStrings": "{fileName} has no translatable text — every value is a number, boolean, null or empty string.",
    "importExport.landing.macula.title": "Macula Hebrew + Greek",
    "importExport.landing.macula.description":
      "Original-language OT/NT with per-word lemma, morphology, and Strong's.",
    "importExport.landing.paired.title": "Paired translation",
    "importExport.landing.paired.description": "Source + target pairs from a spreadsheet to fill the target column.",
    "importExport.landing.tn.title": "Translation Notes",
    "importExport.landing.tn.hint": "TSV",
    "importExport.landing.tn.description": "unfoldingWord notes, shown beside the matching verse as you translate.",
    "importExport.landing.biblica.title": "Biblica Study Bible notes",
    "importExport.landing.biblica.hint": "IDML",
    "importExport.landing.biblica.description":
      "Notes from an InDesign study Bible, Treasure Hunt Bible or Reach 4 Life package — imports the notes only and leaves the scripture untouched.",
    "importExport.landing.obs.title": "Open Bible Stories",
    "importExport.landing.obs.hint": "door43",
    "importExport.landing.obs.description": "Narrative stories with reference images, from unfoldingWord/door43.",
    "importExport.landing.dcs.title": "Door43 (DCS)",
    "importExport.landing.dcs.hint": "upstream",
    "importExport.landing.dcs.description":
      "Import any released Door43 resource as source and pin it to a release — pull upstream changes later.",
    "importExport.landing.youtube.title": "YouTube video",
    "importExport.landing.youtube.description":
      "Link a film, bring captions, or generate them from your original media.",
    "importExport.youtube.description": "Link a YouTube film now, or add a text source for timed segments.",
    "importExport.youtube.source": "Caption source",
    "importExport.youtube.aboutCaptions": "About YouTube captions",
    "importExport.youtube.pictureOnly": "Link the film only",
    "importExport.youtube.captionExport": "Import a caption export",
    "importExport.youtube.originalMedia": "Use original audio or video",
    "importExport.youtube.name": "Film name",
    "importExport.youtube.previewImport": "Preview import",
    "importExport.youtube.linkVideo": "Link film",
    // AQU-1566 (option b): a link-only file's first captions become its rows,
    // attached by a maintainer from its Text view, with no track-editing switch.
    "importExport.youtube.pictureHint": "A maintainer can attach captions later from this file's Text view. They become its rows, ready to translate.",
    "importExport.youtube.media": "Your original audio or video",
    "importExport.youtube.mediaHint": "Upload the original recording with the same timing as the YouTube video. Generate captions using your transcription settings, or review embedded caption tracks if present.",
    "importExport.youtube.captionHint": "Export your captions from YouTube Studio as VTT, SRT, or SBV. YouTube’s player can display captions, but does not share caption text or audio with Aquilla. Text drawn into the video picture is not a subtitle track.",
    "importExport.youtube.importMedia": "Import media and link the film",
    "importExport.youtube.link": "YouTube video link",
    "importExport.youtube.captions": "Your caption export",
    "importExport.youtube.preview": "Preview captions",
    "importExport.youtube.import": "Import captions",
    "importExport.youtube.time": "Time (seconds)",
    "importExport.youtube.text": "Caption text",
    "importExport.landing.gdrive.title": "Google Drive",
    "importExport.landing.gdrive.hint": "cloud",
    "importExport.landing.localFolder.title": "Local folder sync",
    "importExport.landing.localFolder.hint": "live folder",
    "importExport.landing.localFolder.description":
      "Link a folder on this computer to watch source edits as virtual revisions and write translations back to a subfolder.",
    "importExport.localFolder.checking": "Checking linked folder…",
    "importExport.localFolder.unsupportedTitle": "Local folder sync is not supported in this browser",
    "importExport.localFolder.unsupportedBody":
      "Live folder watching and translation write-back require Chrome or Edge (File System Access API), or the Aquilla Desktop app.",
    "importExport.localFolder.unlinkedTitle": "Keep a folder on this computer in sync",
    "importExport.localFolder.unlinkedBody":
      "Source files edited in the folder update as fast virtual revisions (flagging changed lines stale without losing translations), and translations write back automatically into a subfolder.",
    "importExport.localFolder.linkButton": "Link folder",
    "importExport.localFolder.statusWatching": "Watching live",
    "importExport.localFolder.statusSyncing": "Syncing…",
    "importExport.localFolder.statusPermission": "Permission needed",
    "importExport.localFolder.statusPaused": "Watch paused",
    "importExport.localFolder.statusError": "Sync error",
    "importExport.localFolder.statusLinked": "Linked",
    "importExport.localFolder.backendDesktop": "Desktop watcher",
    "importExport.localFolder.backendBrowser": "Browser folder",
    "importExport.localFolder.filesTracked": {
      forms: { one: "{count} file tracked", other: "{count} files tracked" },
      countVar: "count",
    },
    "importExport.localFolder.lastSynced": "Last synced {time}",
    "importExport.localFolder.resumeAccess": "Resume folder access",
    "importExport.localFolder.syncNow": "Sync now",
    "importExport.localFolder.pause": "Pause watch",
    "importExport.localFolder.resume": "Resume watch",
    "importExport.localFolder.unlink": "Unlink folder",
    "importExport.localFolder.unlinkAria": "Unlink local folder",
    "importExport.localFolder.includeSubfolders": "Include subfolders",
    "importExport.localFolder.includeSubfoldersHint":
      "Scan nested folders for source files (the translation output folder and hidden dot-folders are always skipped).",
    "importExport.localFolder.writeBack": "Write back exported translations",
    "importExport.localFolder.writeBackHint":
      "Automatically save updated translations into a subfolder after edits or remote sync (debounced a few seconds).",
    "importExport.localFolder.presetLabel": "Output path and filename convention",
    "importExport.localFolder.presetCustom": "Custom template…",
    "importExport.localFolder.templateLabel": "Save path template (relative to {folder}/)",
    "importExport.localFolder.tokensLabel": "Tokens:",
    "importExport.localFolder.examplePrefix": "Example: {path}",
    "importExport.localFolder.validatedOnly": "Validated cells only",
    "importExport.localFolder.validatedOnlyHint":
      "When on, only approved translations meeting the project's validation threshold are written back (unvalidated drafts are omitted).",
    "importExport.localFolder.thisComputerTitle": "Synced project folders",
    "importExport.localFolder.thisComputerDescription":
      "Local folders linked to Aquilla projects for live virtual-revision imports and automatic translation write-back.",
    "importExport.localFolder.thisComputerEmpty":
      "No project folders linked on this computer yet. Open any project's Import dialog or Project settings → Integrations → Local folder sync to link one.",
    "importExport.localFolder.thisComputerProject": "Project: {name}",
    "importExport.localFolder.thisComputerOpenProject": "Open project",
    "importExport.localFolder.thisComputerUnlinkAria": "Unlink {folder}",
    "importExport.landing.sdbh.title": "SDBH Hebrew lexicon",
    "importExport.landing.sdbh.hint": "UBS MARBLE",
    "importExport.landing.sdbh.description":
      "Semantic Dictionary of Biblical Hebrew — localize definitions and glosses by semantic domain, with lossless export back to the MARBLE XML.",
    "importExport.landing.tm.title": "Translation memory",
    "importExport.landing.tm.hint": "TMX",
    "importExport.landing.tm.description": "Import source/target pairs from a TMX memory file.",

    // — AQU-1527: "From another project" — the established-project source link
    //   (AQU-1525) offered from the Import dialog's landing screen, not only
    //   from Project Settings → Source & sync. Both unusable cases say what
    //   would make it usable rather than hiding the tile, because a hidden
    //   capability is the problem this slice exists to fix.
    "importExport.landing.linkProject.title": "From another project",
    "importExport.landing.linkProject.hint": "live link",
    "importExport.landing.linkProject.description":
      "Read another Aquilla project's source files here. The link is live, so later upstream edits keep flowing through.",
    "importExport.landing.linkProject.alreadyLinkedTooltip":
      "This project already reads its source from another project, and it can only follow one. " +
      "Manage or detach that link in Project settings → Source & sync.",
    "importExport.landing.linkProject.roleTooltip":
      "Project Lead or above required to link a source project.",

    // — Re-import collision panel —
    "importExport.collision.intro": plural({
      one: "The following {count} file already exists in this project. Choose what to do with it.",
      other: "The following {count} files already exist in this project. Choose what to do with each one.",
    }),
    "importExport.collision.updateHint":
      "Updating matches stable units and keeps translations, language lanes, comments, audio, and units missing from the new file.",
    "importExport.collision.ambiguousWarning":
      "Some files have multiple matches. Choose Skip or Import as duplicate for those files.",
    "importExport.collision.mediaUpdateUnavailable":
      "Audio and video files cannot be updated in place. Choose Skip or Import as duplicate for those files.",
    "importExport.collision.applyToAll": "Apply to all:",
    "importExport.collision.updateAll": "Update all",
    "importExport.collision.skipAll": "Skip all",
    "importExport.collision.duplicateAll": "Import all as duplicates",
    "importExport.collision.existing": "Existing: {name}",
    "importExport.collision.updateExisting": "Update existing",
    "importExport.collision.skip": "Skip",
    "importExport.collision.duplicate": "Import as duplicate",
    "importExport.collision.continuing": "Continuing…",

    // — Bible API (helloao.org) panel —
    "importExport.helloao.description":
      "Import a Bible translation from the {link} — over 1,000 versions with section headings and formatting. You can import the whole Bible, a single testament, or individual books.",
    "importExport.helloao.apiLinkText": "Free Use Bible API",
    "importExport.helloao.searchPlaceholder": "Search by language, name, or ID (e.g. 'English', 'BSB')",
    "importExport.helloao.searchAriaLabel": "Search Bible translations",
    "importExport.helloao.failedToLoadList": "Failed to load list: {error}",
    "importExport.helloao.loadingTranslations": "Loading translations…",
    "importExport.helloao.languageAndBookCount": plural(
      { one: "{language} · {count} book", other: "{language} · {count} books" },
      "count",
    ),
    "importExport.helloao.backToList": "Back to translation list",
    "importExport.helloao.license": "license",
    "importExport.helloao.failedToLoadBooks": "Failed to load books: {error}",
    "importExport.helloao.loadingBooks": "Loading books…",
    "importExport.helloao.presetAriaLabel": "Book selection preset",
    "importExport.helloao.presetWholeBible": "Whole Bible",
    "importExport.helloao.presetOldTestament": "Old Testament",
    "importExport.helloao.presetNewTestament": "New Testament",
    "importExport.helloao.booksSelected": "{checked} of {total} books",
    "importExport.helloao.parsingVerses": "Parsing verses…",
    "importExport.helloao.uploadingVerses": "Uploading verses: {enqueued} / {total}",
    "importExport.helloao.approxVerseCount": plural(
      { one: "~{count} verse", other: "~{count} verses" },
      "count",
    ),

    // — Shared —
    "importExport.action.working": "Working…",

    // — eBible corpus panel —
    "importExport.ebible.modeTabsAriaLabel": "eBible import mode",
    "importExport.ebible.modeSource": "New source file",
    "importExport.ebible.modeTarget": "Into target column",
    "importExport.ebible.sourceDescription":
      "Import a Bible translation directly from the {link}. Only redistributable translations are included.",
    "importExport.ebible.corpusLinkText": "BibleNLP/ebible corpus",
    "importExport.ebible.targetDescription":
      "Match eBible verses to existing source cells by canonical reference (e.g. GEN 1:1) and " +
      "fill the target column. A review step lets you keep or replace any existing target content.",
    "importExport.ebible.searchPlaceholder": "Search by language, title, or ID (e.g. 'English', 'KJV')",
    "importExport.ebible.searchAriaLabel": "Search eBible translations",
    "importExport.ebible.otBooks": "{count} OT",
    "importExport.ebible.ntBooks": "{count} NT",
    "importExport.ebible.noCopyrightInfo": "No copyright info.",
    "importExport.ebible.downloading": "Downloading {id}… {progress}",
    "importExport.ebible.matchingVerses": "Matching verses to source cells…",
    "importExport.ebible.preparing": "Preparing…",
    "importExport.ebible.nextReviewMatches": "Next: Review matches",
    "importExport.ebible.preparationFailed": "Preparation failed",
    "importExport.ebible.applyFailed": "Apply failed",
    "importExport.ebible.committingVerses": "Saving {enqueued} / {total} verses…",
    "importExport.ebible.committingVersesIndeterminate": "Saving verses…",
    "importExport.ebible.targetCommitted": "Target verses saved.",
    "importExport.ebible.targetCommittedHint": "The target column will update shortly as the server finishes saving.",

    // — Paratext project preview/choice panel —
    "importExport.paratext.couldNotReadProject": "Couldn't read the project",
    "importExport.paratext.bookProgressLabel": "{book} · book {done} of {total}",
    "importExport.paratext.booksProgressLabel": "{done} / {total} books",
    "importExport.paratext.uploadingBook": "Uploading {book}…",
    "importExport.paratext.couldNotLoadSourceList": "Couldn't load the source list",
    "importExport.paratext.fetchingSource": "Fetching source: {title}…",
    "importExport.paratext.cellsProgress": "{count} / {total} cells · {bookLabel}",
    "importExport.paratext.pickSourceTitle": "Pick a source Bible to align against",
    "importExport.paratext.pickSourceHint":
      "It just needs to be close — verses align by reference (e.g. MAT 1:1). Verses missing on either side stay blank.",
    "importExport.paratext.searchTranslationsPlaceholder": "Search translations (language, name, code)…",
    "importExport.paratext.searchTranslationsAriaLabel": "Search translations",
    "importExport.paratext.loadingSourceList": "Loading source list…",
    "importExport.paratext.projectDetected": plural({
      one: "Paratext project detected — {count} book",
      other: "Paratext project detected — {count} books",
    }),
    "importExport.paratext.languageLabel": "Language: {language}",
    "importExport.paratext.cellsParsedHint": "{count} cells parsed in your browser — review, then choose how to bring it in.",
    "importExport.paratext.readingProject": "Reading project…",
    "importExport.paratext.includeBookAriaLabel": "Include {book}",
    "importExport.paratext.showParsedCellsAriaLabel": "Show the first parsed cells",
    "importExport.paratext.bookCellsCount": "{bookId} · {count} cells",
    "importExport.paratext.duplicateRefsCount": plural({
      one: "{count} duplicate ref",
      other: "{count} duplicate refs",
    }),
    "importExport.paratext.moreCells": "… {count} more",
    "importExport.paratext.howToBringIn": "How should we bring it in?",
    "importExport.paratext.sourceTextTitle": "Source text",
    "importExport.paratext.sourceTextDescription": "A reference Bible to translate from. Books import as source cells.",
    "importExport.paratext.translationInProgressTitle": "Translation in progress",
    "importExport.paratext.translationInProgressDescription":
      "Your team's target text. We'll pair it with a source Bible by verse.",

    // — Upload files panel (the main drag-and-drop importer) —
    "importExport.upload.idmlChecking": "Checking",
    "importExport.upload.idmlOpening": "Opening",
    "importExport.upload.idmlReading": "Reading",
    "importExport.upload.idmlCountSuffix": " ({completed}/{total})",
    "importExport.upload.idmlPhase": "{action} {fileName}{count}…",
    "importExport.upload.oneSpreadsheetAtATime": "Import one spreadsheet at a time so you can map its columns.",
    "importExport.upload.readingFile": "Reading {fileName}…",
    "importExport.upload.analyzingFile": "Analyzing {fileName}…",
    // AQU-2838: a long PDF on a slow device shows it is still moving.
    "importExport.upload.readingPdfPage": "Reading {fileName}: page {page} of {pages}…",
    "importExport.pdfReadingPage": "Reading page {page} of {pages}…",
    "importExport.upload.parseFailed": "Parse failed",
    "importExport.upload.finishingUp": "Finishing up…",
    "importExport.upload.finalizationFailed": "Import finalization failed",
    "importExport.upload.uploadingFile": "Uploading {fileName}…",
    // AQU-2837: Import and transcribe… refused for a film whose sound this
    // device can't hold in memory to transcribe (behind the (i) beside it).
    "importExport.recordingChoice.filmTooLong": "This film is too long to transcribe on import. Import it whole, then Split into lines.",
    "importExport.recordingChoice.filmTooLongTouch": "This film is too long to transcribe on a phone or iPad: the device doesn't have the memory to hold the whole film at once, and Split into lines needs that same memory. Import it whole here, then open the project on a computer to transcribe it or split it into lines.",
    // AQU-2837: a big recording's or film's upload, under its progress bar.
    "importExport.upload.mediaSent": "{sent} of {total}",
    "importExport.upload.mediaRate": "{rate}/s",
    "importExport.upload.mediaMinutesLeft": plural({
      one: "about {count} minute left",
      other: "about {count} minutes left",
    }),
    "importExport.upload.mediaUnderAMinute": "less than a minute left",
    "importExport.upload.waitingForConnection": "Waiting for connection…",
    "importExport.upload.mediaResumed": "Carrying on from where the last upload of this file stopped.",
    "importExport.upload.aligningIdmlStyles": "Aligning styles in {fileName}… {count}/{total}",
    "importExport.upload.notAttempted": "not attempted after an earlier file failed",
    "importExport.upload.castAssignmentsLabel": "Cast assignments",
    "importExport.upload.importFinalizationLabel": "Import finalization",
    "importExport.upload.cellsProgress": "{count} / {total} cells",
    "importExport.upload.dragDropHint": "Drag & drop files here, or",
    "importExport.upload.chooseFiles": "Choose files",
    "importExport.upload.chooseFolder": "Choose folder",
    "importExport.upload.categoryScripture": "Scripture",
    "importExport.upload.categoryTranslation": "Translation",
    "importExport.upload.formatsTranslation": "XLIFF/XLF, TMX, CSV/TSV",
    "importExport.upload.categoryDocuments": "Documents",
    "importExport.upload.formatsDocuments": "DOCX, PDF, TXT, MD, HTML, EPUB, JSON/ARB, PPTX, IDML (InDesign)",
    "importExport.upload.categoryLocalization": "Localization",
    "importExport.upload.formatsLocalization": "PO/POT, Java properties",
    "importExport.upload.categorySubtitles": "Subtitles",
    "importExport.upload.formatsSubtitles": "VTT, SRT, SBV",
    "importExport.upload.categoryParatextProject": "Paratext project",
    "importExport.upload.zipOrFolder": ".zip or folder",
    "importExport.upload.categoryOtherFormats": "Other formats",
    "importExport.upload.otherFormatsHint": "AI-assisted when configured, always reviewed before import",
    // AQU-2682: the Upload files panel for a Project Lead the server will not
    // take source audio from (his access does not cover every language), and
    // the moment before the server has answered.
    "importExport.upload.mediaNeedsEveryLanguage":
      "Importing audio or video adds the recording every language shares, so it needs access to every language in this project. A maintainer can import it.",
    "importExport.upload.mediaAccessChecking": "Checking whether you can import audio or video. Try again in a moment.",
    // AQU-2836: the same moment while offline, when the server cannot answer.
    "importExport.upload.mediaAccessOffline": "You're offline. Connect to import audio or video.",

    // — Main ImportDialog shell (title bar + top-level error frames) —
    "importExport.dialog.titleDirection": "Set translation direction",
    "importExport.dialog.titleResult": "Import complete — some items skipped",
    "importExport.dialog.titleCollision": "Re-import detected",
    "importExport.dialog.backToFileSelection": "Back to file selection",
    "importExport.dialog.backToImportTypes": "Back to import types",
    "importExport.dialog.titlePreview": "Import preview",
    "importExport.dialog.titleHelloao": "Bible API (helloao.org)",
    "importExport.dialog.titleTn": "Translation Notes (TSV)",
    "importExport.dialog.titleSpreadsheet": "Spreadsheet (CSV / XLSX)",
    "importExport.dialog.titleJsonKeys": "JSON keys",
    "importExport.dialog.titlePaired": "Paired translation import",
    "importExport.dialog.finishSaveFailed": "Couldn't finish saving your import — please try again. ({message})",
    "importExport.dialog.saveFailed": "Couldn't save your import — please try again. ({message})",
    "importExport.dialog.pairedNeedsSourceCells":
      "Paired translation import requires existing source cells in this project. Import source files first.",

    // — IDML export format copy (src/lib/idml/release-gate.ts rollout stages) —
    "importExport.idml.labelNative": "InDesign (.idml)",
    "importExport.idml.descriptionNative":
      "Adobe-validated native IDML round-trip. Protected translations are written only into their " +
      "original text slots; layout reflow and overset remain possible when translated text length " +
      "or font coverage changes.",
    "importExport.idml.labelBeta": "InDesign IDML (beta)",
    "importExport.idml.descriptionBeta":
      "Protected IDML round-trip beta. Export is blocked if any locator or anchor cannot be proven, " +
      "and Adobe validation evidence is required for every release.",
    "importExport.idml.labelInternal": "InDesign IDML (internal preview)",
    "importExport.idml.descriptionInternal": "Internal protected-content preview. Native formatting fidelity is not claimed.",
    "importExport.idml.labelExperimental": "InDesign IDML (experimental)",
    "importExport.idml.descriptionExperimental":
      "Protected translations are written only into their original text slots while the rest of the " +
      "IDML package stays unchanged. Export is blocked if any locator or protected anchor cannot be " +
      "proven. Adobe-native fidelity is not claimed until the automated InDesign gate passes.",

    // — Export dialog: format list (BASE_FORMAT_OPTIONS) —
    "importExport.format.usfm.label": "USFM",
    "importExport.format.usfm.description":
      "Round-trip USFM with translations injected back into the original markup. Requires the " +
      "original file data on the server (re-import to enable for older files).",
    "importExport.format.docx.label": "Word (.docx)",
    "importExport.format.docx.description":
      "Translations injected back into the original Word document. Paragraph/heading structure is " +
      "preserved; per-run bold/italic inside translated paragraphs is not preserved. Requires the " +
      "original file to have been imported after round-trip export support was added — files " +
      "imported before then may lack a stored original (re-import to enable).",
    // AQU-2551 (question 54): offered where the round-trip Word export is not.
    "importExport.format.docxLines.label": "New Word document (.docx)",
    "importExport.format.docxLines.description":
      "A new Word document written from the lines: headings stay headings, each paragraph's lines " +
      "are one paragraph, and notes are Word footnotes. The original file's page layout is not kept.",
    // AQU-2680 (question 54): offered beside "New Word document"; the browser's print window saves the PDF.
    "importExport.format.pdfPrint.label": "PDF (.pdf)",
    "importExport.format.pdfPrint.description":
      "Laid out like the new Word document and opened in your browser's print window, where you " +
      "choose \"Save as PDF\". Notes are listed at the end.",
    "importExport.format.pptx.label": "PowerPoint (.pptx)",
    "importExport.format.pptx.description":
      "Translations injected back into the original slide deck. Slide/shape/paragraph structure is " +
      "preserved; mixed per-run formatting inside a translated paragraph keeps the first run's " +
      "styling. Requires the original file to have been imported after round-trip export support " +
      "was added — re-import older files to enable.",
    // AQU-525: JSON round-trip — only the keys the user picked at import are
    // rewritten; the rest of the document is preserved.
    "importExport.format.json.label": "JSON",
    "importExport.format.json.description":
      "Translations written back into the original JSON document at the keys you chose when " +
      "importing. Every other key, value and nesting level is preserved. Requires the original " +
      "file data on the server (re-import to enable for older files).",
    "importExport.format.sdbhXml.label": "SDBH XML (MARBLE)",
    "importExport.format.sdbhXml.description":
      "Localized lexicon reinjected into the original MARBLE XML edition — pick the original " +
      "SDBH-<lang>.XML as the skeleton. Whole-project export across all lexicon files.",
    "importExport.format.txt.label": "Plain text",
    "importExport.format.txt.description":
      "Round-trip plain text: paragraph structure preserved; untranslated paragraphs keep source " +
      "(media lines use their transcription).",
    "importExport.format.md.label": "Markdown",
    "importExport.format.md.description":
      "Round-trip Markdown: headings, ordered/unordered lists and quotes reconstructed; untranslated blocks keep source (media lines use their transcription).",
    "importExport.format.html.label": "Web page",
    // AQU-2224: AQU-2184 taught the page the book's layout, so the description no
    // longer says it is dropped. Wording approved by Ryder on the ticket
    // (2026-11-03). The format is offered for a Bible book only (ExportDialog's
    // `offersHtmlPage`), so there is no sentence for non-scripture files.
    "importExport.format.html.description":
      "A readable page of the book in one self-contained file: chapter index, numbered verses and " +
      "section headings, with paragraphs and poetry lines as the book lays them out and each " +
      "chapter's footnotes listed at its end. For reviewers and printing. Untranslated lines show " +
      "their source text, marked. Not for re-import.",
    "importExport.format.tsv.label": "Bilingual TSV",
    "importExport.format.tsv.description": "id/source/target tab-separated, one row per segment.",
    "importExport.format.csv.label": "Bilingual CSV",
    "importExport.format.csv.description": "RFC 4180 id/source/target, one row per segment.",
    "importExport.format.xlf.label": "XLIFF 1.2",
    "importExport.format.xlf.description":
      "Bilingual XLIFF for CAT tools — schema-valid, segment states mapped, imported inline tags " +
      "preserved for unedited segments.",
    "importExport.format.tmx.label": "TMX 1.4b",
    "importExport.format.tmx.description":
      "Translation memory exchange — DTD-valid, imported inline tags preserved for unedited pairs.",
    "importExport.format.srt.label": "SRT (subtitles)",
    "importExport.format.srt.description":
      "SubRip subtitles: numbered cues with millisecond timecodes; translated text per cue, source " +
      "kept for untranslated cues (media lines use their transcription).",
    "importExport.format.vtt.label": "WebVTT (subtitles)",
    "importExport.format.vtt.description":
      "Subtitle file with timed cues. Cast-assigned cells are wrapped in <v Name> voice tags for " +
      "round-trip speaker identity.",
    // AQU-646: the character export is the one long enough that you close the
    // dialog and do something else, so it reports through a toast as well.
    "importExport.status.preparingCharacterExport": "Preparing the character export…",
    "importExport.status.decodingPercent": "Decoding recordings — {pct}%",
    "importExport.status.buildingArchive": "Building the archive…",
    "importExport.format.audioByCharacter.label": "Audio by character",
    // AQU-646: rewritten from "clips concatenated" — the export no longer
    // butts takes end to end. Each one is placed at its own second on a track
    // of silence, so the files drop onto a DAW already aligned.
    // AQU-2488 (review, Nov 9): lined up with the film only when the file
    // follows its source; a second voice and each music or effects track are
    // files of their own.
    "importExport.format.audioByCharacter.description":
      "One WAV per character, with every take where it plays and silence in between. All files " +
      "start at 0:00 and are the same length, so they drop onto a DAW already lined up with each " +
      "other, and with the film when the file follows its source. A second voice on an added " +
      "track, and each music or effects track, is a file of its own.",
    "importExport.format.audioByLine.label": "Audio by line",
    "importExport.format.audioByLine.description":
      "One file per recording, numbered in playing order and named by character. Each WAV carries " +
      "a broadcast timestamp a DAW can place from, and a manifest.csv lists every file with its " +
      "timecode. For reviewing and re-recording individual lines.",
    "importExport.format.audioChapter.label": "Chapter audio",
    // AQU-2488 (review, Nov 9): the chapter as Play plays it, no longer the
    // verses joined end to end.
    "importExport.format.audioChapter.description":
      "One continuous WAV per chapter, as Play plays it: every track, in the order it plays, " +
      "with its pauses and overlaps. For community check — play the chapter straight through " +
      "outside the editor.",
    "importExport.format.audioEpisode.label": "Full episode audio",
    "importExport.dialog.audioEpisodeModeLabel": "Full episode",
    "importExport.dialog.audioEpisodeModeHint":
      "One mono file, as long as the episode, with every character's lines at their own place on " +
      "the timeline and silence in between. Starts at 0:00, so it lines up with the film when " +
      "the file follows its source.",
    "importExport.status.preparingEpisodeExport": "Preparing the full-episode file…",
    "importExport.status.buildingEpisodeFile": "Building the episode file…",
    "importExport.status.exportedEpisodeAudio": "Exported the full episode as one audio file.",
    "importExport.status.episodeVoicesOnly":
      "Full episode carries the voice tracks only, and this file's recordings are all on music or effects tracks.",
    "importExport.dialog.episodeEstimate": plural({
      one: "One file, about {count} minute long ({size}). {time}",
      other: "One file, about {count} minutes long ({size}). {time}",
    }),
    "importExport.dialog.episodeEstimateTime": plural({
      one: "Preparing it usually takes about {count} minute.",
      other: "Preparing it usually takes about {count} minutes.",
    }),
    "importExport.dialog.episodeConfirmTitle": "Export the full episode?",
    "importExport.dialog.episodeConfirmCloseNote":
      "You can close this window and keep working while it is prepared. A notice in the corner " +
      "shows progress, lets you cancel, and tells you when the download starts.",
    "importExport.dialog.episodeConfirmStart": "Start export",
    // AQU-2838 (slow machines): audio by line over what this device can hold
    // at once (about 300 MB on an iPad or phone) offers to come out in parts.
    "importExport.dialog.lineSplitTitle": "Download it in parts?",
    "importExport.dialog.lineSplitBody": plural({
      one: "These recordings come to about {size}, more than this device can safely hold at once. Aquilla can download them as {count} smaller zip file instead, one after another. Each line keeps its number.",
      other: "These recordings come to about {size}, more than this device can safely hold at once. Aquilla can download them as {count} smaller zip files instead, one after another. Each line keeps its number.",
    }),
    "importExport.dialog.lineSplitParts": plural({
      one: "Download {count} file",
      other: "Download {count} files",
    }),
    "importExport.dialog.lineSplitWhole": "Export as one file",
    "importExport.status.linePart": "Part {part} of {parts}: {progress}",
    // AQU-2811: full-episode layout and preview.
    "importExport.dialog.episodeLayout": "When a line runs long",
    "importExport.dialog.episodeLayoutNoOverlap": "Push the next line later",
    "importExport.dialog.episodeLayoutNoOverlapHint": "Only one voice at a time. Each line still starts at its own time unless the line before it is still speaking.",
    "importExport.dialog.episodeLayoutTimed": "Keep every line at its own time",
    "importExport.dialog.episodeLayoutTimedHint": "Stays in sync with the original, but a long line plays over the start of the next one.",
    "importExport.dialog.episodePreview": "Listen to the whole episode",
    "importExport.dialog.episodePreviewAgain": "Rebuild the preview",
    "importExport.dialog.episodePreviewPlayer": "Full-episode preview",
    "importExport.status.episodePreviewReady": "The full episode is ready to listen to.",
    "importExport.status.exportKeepsRunning": "You can close this window. The export keeps going.",
    "importExport.status.exportCancelled": "Export canceled. Nothing was downloaded.",
    // AQU-2680: the notes list at the end of the HTML page export and the PDF's print page.
    "importExport.htmlPage.notes": "Notes",
    "importExport.htmlPage.backToText": "Back to text",
    // AQU-2680: the PDF export opens the print window; the person saves the PDF there. Shown before
    // it opens and still there after it closes (re-check finding 5), so it is worded for both.
    "importExport.status.pdfChooseSaveAsPdf": "In the print window, choose \"Save as PDF\" to save the file.",
    // AQU-2680 re-check finding 3: beside the print message, for a browser that cannot print but doesn't say so.
    "importExport.dialog.pdfOrDownloadWord": "Or download the Word file",
    // AQU-2680: printing is not available here (another app's built-in browser), so the PDF export saved the Word file.
    "importExport.status.pdfFellBackToWord": "Printing isn't available here, so this is the Word file. Save it as PDF from Word or Pages, or open this page in Safari or Chrome.",
    "importExport.dialog.audioChapterModeLabel": "By chapter",
    "importExport.dialog.audioChapterModeHint":
      "One file per chapter, as Play plays it: every track, in the order it plays, with its " +
      "pauses. For community check — play the chapter straight through.",
    // AQU-2488 (review, Nov 9): the By character and By line hints, through
    // the catalogue (they were written into the dialog), and true again.
    "importExport.dialog.audioCharacterModeHint":
      "One track per character, every take where it plays. All the tracks start at 0:00 and are " +
      "the same length, so they drop onto a DAW already lined up with each other, and with the " +
      "film when the file follows its source. A second voice, and each music or effects track, " +
      "is a track of its own. For mixing.",
    // AQU-2488 (second review, Nov 9): a film whose length is not stored, so
    // the files cannot run to its end. AQU-2488 (third review, Nov 10): only
    // what is known. It is not always a film linked from the web: an imported
    // film whose length could not be measured stores none either.
    "importExport.dialog.audioFilmLengthUnknown":
      "This file's film has no length stored, so the tracks and chapter files end at the last line, not at the end of the film.",
    "importExport.dialog.audioLineModeHint":
      "One file per recording, numbered in playing order, each WAV carrying a timestamp a DAW can " +
      "place it from — plus a list of where each sits, and of any line with no file. For " +
      "reviewing and re-recording individual lines.",
    "importExport.dialog.includeChapterHeadings": "Include chapter headings",
    "importExport.dialog.includeChapterHeadingsHint":
      "Adds each heading's recording to its chapter file, in reading order. Off keeps the file to verses only.",
    // AQU-1575: the file format a broadcast studio asks for, by name.
    "importExport.dialog.lineAudioWav": "Convert every recording to WAV (16-bit, 48 kHz, mono)",
    // Sam, question 93: an audio export's mono loudness.
    "importExport.dialog.monoLoudness": "Mono loudness",
    "importExport.dialog.monoLoudnessHeard": "As heard",
    "importExport.dialog.monoLoudnessMeter": "As a single-channel meter reads it",
    "importExport.dialog.monoLoudnessInfoLabel": "About mono loudness",
    "importExport.dialog.monoLoudnessInfo":
      "A mono file plays on both speakers, so it sounds about 3 dB louder than one channel measures. Pick the meter reading if a delivery checks mono files on a loudness meter. Every export is mono today, and only evened-out takes change.",
    "importExport.dialog.monoLoudnessHeld": plural({
      one: "{count} take can’t go all the way up to the meter reading; it’d distort or raise too much hiss.",
      other: "{count} takes can’t go all the way up to the meter reading; they’d distort or raise too much hiss.",
    }),
    // AQU-2488 (review, Nov 9): a trimmed, cut or levelled take is written as
    // WAV either way (an export contains what you hear).
    "importExport.dialog.lineAudioWavHint":
      "For broadcast delivery. Off, a recording that plays whole at its recorded level is copied as it was saved, which may be compressed or at a lower sample rate; one that is trimmed, cut, has its own volume or fades, would pass full volume, or has damaged samples is written as WAV either way.",
    // AQU-2489 (Sam, Nov 9, q13 and q22): the joined audio exports' format.
    "importExport.dialog.audioFormat": "Format",
    "importExport.dialog.audioFormatInfoLabel": "About this format",
    "importExport.dialog.audioFormatMp3Info":
      "An MP3 comes out very slightly quieter than the WAV, so it can't clip in a player. Some players also start an MP3 a few hundredths of a second late, enough to drift off the picture.",
    // AQU-2489 (Sam, Dec 16): the format's settings, each its own small menu
    // beside Format, and the MP3's one visible line.
    "importExport.dialog.audioFormatBitDepth": "Bit depth",
    "importExport.dialog.audioFormatSampleRate": "Sample rate",
    "importExport.dialog.audioFormatChannels": "Channels",
    "importExport.dialog.audioFormatQuality": "Quality",
    "importExport.dialog.audioFormatMono": "Mono",
    "importExport.dialog.audioFormatStereo": "Stereo",
    "importExport.dialog.audioFormatBits": "{n}-bit",
    "importExport.dialog.audioFormatKhz": "{n} kHz",
    "importExport.dialog.audioFormatKbps": "{n} kbit/s",
    "importExport.dialog.audioFormatMp3Line": "For a mix under picture, use WAV.",
    "importExport.dialog.chapterStitchPreview":
      "{clips} verses recorded · {chapters} chapters",
    "importExport.status.stitchingChapterAudio": "Stitching chapter audio…",
    "importExport.status.exportedAudioChapters": plural({
      one: "Exported {count} chapter as a continuous audio file.",
      other: "Exported {count} chapters as continuous audio files.",
    }),
    // AQU-2488 (fifth review, Nov 10): By character's and By line's result
    // lines, which were written into the dialog, through the catalogue.
    "importExport.status.exportedCharacterTracks": plural({
      one: "Exported {count} character track.",
      other: "Exported {count} character tracks.",
    }),
    "importExport.status.exportedRecordings": plural({
      one: "Exported {count} recording.",
      other: "Exported {count} recordings.",
    }),
    "importExport.status.audioExportedWithNotes": "{exported} {notes}.",
    // …and the recordings an export left out for want of a place, by why, as
    // its list (not-exported.csv) says it, true in either timing.
    "importExport.status.audioLeftOutNoTime": plural({
      one: "{count} recording is on a line with no time, so it was left out",
      other: "{count} recordings are on lines with no time, so they were left out",
    }),
    "importExport.status.audioLeftOutNotASection": plural({
      one: "{count} recording is on a line that is not a section of this file's recording, so it was left out",
      other: "{count} recordings are on lines that are not sections of this file's recording, so they were left out",
    }),
    // AQU-2488 / AQU-2489 (review, Nov 9): an audio export refused by its
    // file format, said plainly.
    "importExport.status.audioTooLong":
      "This export would make a file of about {hours} hours, and a {format} file can hold at most {maxHours} hours. Export fewer lines at a time.",
    "importExport.status.audioCannotWrite":
      "This browser cannot write {format} files. Choose WAV, or export from a browser that can.",
    // AQU-2488 (fifth review, Nov 10): memory as well as storage, in one
    // sentence.
    "importExport.status.audioWriteFailed":
      "The browser ran out of memory or storage while writing the audio, so the export stopped.",
    "importExport.status.audioEncodeFailed":
      "The browser's audio encoder stopped part-way, so the file could not be finished. Try again.",
    // AQU-2488 (review, Nov 9): why an audio export has nothing to write, the
    // true reason each time.
    "importExport.status.audioNoneFound": "No recordings found in this file, so there is nothing to export.",
    // AQU-2488 (fifth review, Nov 10): a line with no time has no place in
    // either timing, so the timing is no longer named.
    "importExport.status.audioNonePlaced": plural({
      one: "The {count} recording here is on a line with no time, so there is nothing to export.",
      other: "All {count} recordings here are on lines with no time, so there is nothing to export.",
    }),
    "importExport.status.audioNoneInSections": plural({
      one: "The {count} recording here is on a line that is not a section of this file's recording, so there is nothing to export.",
      other: "All {count} recordings here are on lines that are not sections of this file's recording, so there is nothing to export.",
    }),
    "importExport.status.audioNoneReadable": plural({
      one: "The {count} recording could not be read, so the export would be empty.",
      other: "None of the {count} recordings could be read, so the export would be empty.",
    }),
    // AQU-2488 (sixth review, Nov 11): By line with the WAV box ticked, when
    // this browser could decode none of them.
    "importExport.status.audioNoneReadableHere": plural({
      one: "This browser could not read the {count} recording. Untick Convert to WAV to get it as it was saved, or try another browser.",
      other: "This browser could not read any of the {count} recordings. Untick Convert to WAV to get them as they were saved, or try another browser.",
    }),
    "importExport.status.audioNoneExportable": plural({
      one: "The {count} recording cannot be exported. Not validated: {withheld}. Could not be read: {unreadable}. With no place in this file: {unplaced}.",
      other: "None of the {count} recordings can be exported. Not validated: {withheld}. Could not be read: {unreadable}. With no place in this file: {unplaced}.",
    }),
    // AQU-2488 (review, Nov 9): recordings that could not be read, by name.
    // Nothing is put in their place.
    "importExport.status.audioUnreadable": plural({
      one: "{count} recording could not be read ({lines}), so its line is silent or has no file",
      other: "{count} recordings could not be read ({lines}), so their lines are silent or have no file",
    }),
    // AQU-2488 (sixth review, Nov 11): By line. Recordings this browser could
    // not decode, apart from those truly missing: copied as saved with the
    // WAV box off, not written with it ticked.
    "importExport.status.audioUnreadHereCopied": plural({
      one: "{count} recording this browser could not read ({lines}) was copied as it was saved, not measured",
      other: "{count} recordings this browser could not read ({lines}) were copied as they were saved, not measured",
    }),
    "importExport.status.audioUnreadHereNotConverted": plural({
      one: "{count} recording could not be read by this browser ({lines}), so it has no file: untick Convert to WAV to get it as it was saved, or try another browser",
      other: "{count} recordings could not be read by this browser ({lines}), so they have no file: untick Convert to WAV to get them as they were saved, or try another browser",
    }),
    // AQU-2488 (fifth review, Nov 10): what an audio export did to its sound,
    // after it finishes, so nobody has to open its list to learn it.
    "importExport.status.audioTurnedDown": plural({
      one: "{count} file was turned down {db} dB so it would not pass full volume",
      other: "{count} files were turned down so they would not pass full volume, the most by {db} dB",
    }),
    "importExport.status.audioDamageSilenced": plural({
      one: "{count} damaged sample in a recording was silenced",
      other: "{count} damaged samples in the recordings were silenced",
    }),
    // AQU-2488: "Validated translations only" left no recording to write.
    "importExport.status.audioNothingApproved": plural({
      one: "The {count} recording in this export isn't validated yet, so there is nothing to export.",
      other: "None of the {count} recordings in this export are validated yet, so there is nothing to export.",
    }),
    "importExport.format.characterSheets.label": "Character sheets (corrected)",
    "importExport.format.characterSheets.description":
      "Exports both character spreadsheets — subtitle and audio — in their original columns, with every resolved disagreement applied. Lines still in dispute stay unchanged.",
    "importExport.format.projectReport.label": "Project report",
    "importExport.format.projectReport.description":
      "One document for the whole project: open disagreements, what is recorded and what is not, " +
      "cues with no subtitle behind them, the timing correction each episode was imported with, " +
      "characters spelled more than one way, and any episode that could not be read.",
    "importExport.format.plainTextDump.label": "Plain-text dump",
    "importExport.format.plainTextDump.description": "Every translated segment, one per line. Quick content extraction only.",
    "importExport.format.metadataCsv.label": "Metadata spreadsheet",
    "importExport.format.metadataCsv.description":
      "Cast (voice/character), camera angle, and cell ref — one row per cell. Export only; the " +
      "project remains the source of truth.",

    // — Export dialog shell —
    "importExport.dialog.downloadFile": "Download {fileName}",
    "importExport.dialog.nativeFormatHint": "{label} — your file in its original format, with current translations.",
    "importExport.dialog.someFormattingMayNotCarryOver": "Some inline formatting may not carry over.",
    // AQU-1068 (rewritten 2026-09-09): shown beside a native round-trip format
    // when this file has cells somebody added or removed in the app. These
    // exports put translations back into the client's OWN file, so what happens
    // to that content differs per format and is worth saying plainly rather
    // than warning about.
    //
    // Its predecessor said added cells could never be included. That is no
    // longer true for USFM, Word or PowerPoint, and it was never true for the
    // rendered formats it also reached (csv, tsv, xliff, tmx, md, txt all carry
    // added lines fine — see exporters/added-lines.test.ts).
    "importExport.dialog.structuralNoteUsfm":
      "Content added here is written into the verse it follows, with no new verse number. " +
      "Content removed here is left out.",
    "importExport.dialog.structuralNoteDocx":
      "Content added here becomes a new paragraph after the one it follows. " +
      "Content removed here is left out.",
    "importExport.dialog.structuralNotePptx":
      "Content added here becomes a new paragraph after the one it follows, and a slide may " +
      "overflow. Content removed here is left out.",
    "importExport.dialog.structuralNoteUnplaceable":
      "Cells can\u2019t be added or removed on this kind of file, so this export matches the original.",
    "importExport.dialog.structuralNoteLegacy":
      "This file was imported before we recorded where each paragraph came from, so content " +
      "added or removed here can\u2019t be placed in it.",
    // AQU-1423: a SECOND line beside the note above, and only on a file that
    // has cells hidden in the app. Every format that can drop content drops
    // them; InDesign cannot, and a person handing that file to a typesetter has
    // to know the parked text is still in it.
    "importExport.dialog.hiddenNoteDropped": "Cells hidden here are left out.",
    "importExport.dialog.hiddenNoteKeepsOriginal":
      "Cells hidden here can\u2019t be dropped from this kind of file, so they keep their " +
      "original text \u2014 they carry no translation.",
    "importExport.dialog.formatOptionAriaLabel": "{label} ({ext})",
    "importExport.dialog.lossyBadge": "lossy",
    "importExport.dialog.permissionRequiredAriaLabel": "Export permission required",
    "importExport.dialog.noExportPermission": "You don't have export permission",
    "importExport.dialog.permissionExplanation":
      "An organization owner has restricted exporting to higher roles. Ask an owner to raise your " +
      "role, or read how roles and permissions work.",
    "importExport.dialog.permissionsLinkText": "Roles & permissions — help.aquilla.app",
    "importExport.dialog.validationDoesNotBlockAriaLabel": "Validation flags do not block export",
    "importExport.dialog.outstandingFlagsNote": plural({
      one: "This file has {count} outstanding validation flag (terminology, HTML/markup, punctuation, etc.). This {wontBlock} — download now and resolve it anytime.",
      other: "This file has {count} outstanding validation flags (terminology, HTML/markup, punctuation, etc.). These {wontBlock} — download now and resolve them anytime.",
    }),
    "importExport.dialog.untranslatedNote": plural({
      one: "{count} line in this file has no translation yet. This {wontBlock}.",
      other: "{count} lines in this file have no translation yet. This {wontBlock}.",
    }),
    "importExport.dialog.wontBlockExport": "won't block your export",
    "importExport.dialog.exportToAnotherFormat": "Export to another format",
    "importExport.dialog.formatLegend": "Format",
    "importExport.dialog.formatGroupAriaLabel": "Export format",
    "importExport.dialog.scopeLegend": "Scope",
    "importExport.dialog.scopeGroupAriaLabel": "Export scope",
    "importExport.dialog.scopeProject": "Whole project",
    "importExport.dialog.scopeNotSupportedHint": "Project scope not supported for this format.",
    "importExport.dialog.scopeAlwaysProjectHint": "This format always exports the whole project.",
    "importExport.dialog.chooseSdbhSkeleton": "Choose skeleton (SDBH-<lang>.XML)",
    "importExport.dialog.sdbhSkeletonHint":
      "Usually the same edition you imported — its structure is preserved byte-for-byte; only the " +
      "localized definition, gloss, comment, and domain-label text is replaced.",
    "importExport.dialog.voiceLegend": "Voice",
    "importExport.dialog.voiceFilterAriaLabel": "Filter export by voice",
    "importExport.dialog.allVoices": "All voices",
    "importExport.dialog.voiceFilterHint": "Export will include only cells assigned to {voice}, across all camera angles.",
    // — AQU-1148: what the exported file is allowed to contain. The hints say
    //   exactly what lands in the file, because "approved text" was being
    //   claimed for output that mixed validated text, unreviewed drafts and
    //   untranslated source. —
    "importExport.dialog.contentLegend": "Content",
    "importExport.dialog.contentModeAriaLabel": "What the exported file contains",
    "importExport.dialog.contentModeCurrent": "Current translations",
    "importExport.dialog.contentModeValidatedOnly": "Validated translations only",
    "importExport.dialog.contentModeCurrentHint":
      "Every cell's current text — validated, unvalidated draft and AI draft alike. Untranslated cells are filled with the source text, so the file will not show which parts are validated.",
    "importExport.dialog.contentModeValidatedOnlyHint":
      "Only cells that meet this project's validation threshold. Everything else is left " +
      "out — no unreviewed drafts and no source-language filler.",
    "importExport.dialog.contentModeValidatedOnlyRoundTripHint":
      "Only cells that meet this project's validation threshold are written into your " +
      "original document. Anything else keeps the words already in the file you uploaded.",
    "importExport.dialog.contentModeValidatedCount":
      plural({
        one: "{validated} of {count} cell in this file is validated.",
        other: "{validated} of {count} cells in this file are validated.",
      }),
    "importExport.dialog.chapterFilterAriaLabel": "Filter export by chapter",
    "importExport.dialog.allChapters": "All chapters",
    "importExport.dialog.chapterFilterHint": "Export will include only the cells in {chapter}.",
    "importExport.dialog.filenameLegend": "Filename",
    "importExport.dialog.filenameAriaLabel": "Export filename (without extension)",
    "importExport.dialog.projectScopeUsesProjectName": "Project-scope exports use the project name.",
    "importExport.dialog.appendTimestamp": "Append timestamp",
    "importExport.dialog.appendLangTag": "Append language tag",
    "importExport.dialog.noCellsWithAudio": "No cells with audio found in this file.",
    "importExport.dialog.clipCount": plural({ one: "{count} clip", other: "{count} clips" }),

    // — Export dialog: subtitle-shape checkboxes (rendered on the dubbing
    //   file's own card, and in the fold for anything converting to VTT) —
    "importExport.dialog.subtitleFileHeading": "Subtitle file",
    "importExport.dialog.vttSplitCues": "Split overlapping cues",
    "importExport.dialog.vttSplitCuesHint":
      "Where two characters speak at once, both lines share one cue instead of overlapping — the " +
      "shape some subtitle tools require.",
    "importExport.dialog.vttIncludeSource": "Include the source text",
    "importExport.dialog.vttIncludeSourceHint":
      "Each cue carries the original line above the translation — for playing against the film " +
      "and checking the two line by line.",
    "importExport.dialog.vttExcludeLabels": "Leave out character names",
    "importExport.dialog.vttExcludeLabelsHint":
      "For a tool that would show the speaker tags as literal text.",

    // — Export dialog: who is recorded and who is not (audio export preview) —
    "importExport.dialog.characterPreviewHeading": "Preview",
    "importExport.dialog.noCharactersInFile": "No characters found in this file.",
    "importExport.dialog.characterLineCount": plural({
      one: "{count} line",
      other: "{count} lines",
    }),
    "importExport.dialog.stillToRecordCount": "{count} still to record",
    "importExport.dialog.untimedClipCount": "{count} with no time",
    "importExport.dialog.nothingRecordedYet": "Nothing is recorded yet, so there is nothing to export.",
    // AQU-2488 (review, Nov 9): recorded lines this file cannot place.
    "importExport.dialog.nothingPlaced": plural({
      one: "{count} recording is on a line with no time, and this file follows its source, so it has no place in the export.",
      other: "{count} recordings are on lines with no time, and this file follows its source, so they have no place in the export.",
    }),
    // AQU-2488 (review, Nov 9): every export now carries the added voice
    // tracks, so this shows only when the takes are on a music or effects
    // track, or on a track no longer on the timeline. Say which is which.
    // AQU-2488 (second review, Nov 9): By line writes music and effects takes
    // too, in their track's folder.
    "importExport.dialog.nothingOnMainTrack": plural({
      one: "No line is recorded on a voice track yet. {count} take is on a music or effects track, which By character, By line and By chapter include, or on a track no longer on the timeline, which no export includes.",
      other: "No line is recorded on a voice track yet. {count} takes are on a music or effects track, which By character, By line and By chapter include, or on a track no longer on the timeline, which no export includes.",
    }),
    "importExport.dialog.unrecordedCharacterCount": plural({
      one: "{count} character with nothing recorded yet",
      other: "{count} characters with nothing recorded yet",
    }),
    // AQU-965: what the audio card says before the export runs about lines
    // whose shipping take nobody has validated.
    "importExport.dialog.audioUnvalidatedNote": plural({
      one: "{count} line will export a recording nobody has validated.",
      other: "{count} lines will export recordings nobody has validated.",
    }),
    "importExport.dialog.audioUnvalidatedOmittedNote": plural({
      one: "{count} line has no validated recording and will be left silent.",
      other: "{count} lines have no validated recording and will be left silent.",
    }),
    "importExport.dialog.audioUnvalidatedLinesAria": "Lines with an unvalidated recording",
    "importExport.dialog.audioUnvalidatedShowLine": "Show line {line}",
    "importExport.dialog.audioUnvalidatedMore": "+{count} more",
    "importExport.dialog.untimedRecordingsNote": plural({
      one: "{count} recording is on a line with no time, so it will be left out.",
      other: "{count} recordings are on lines with no time, so they will be left out.",
    }),

    // — Export dialog: the per-section cards a dubbing file gets —
    "importExport.dialog.audioSectionTitle": "Audio",
    "importExport.dialog.audioShapeGroupAriaLabel": "Audio export shape",
    "importExport.dialog.exportAudio": "Export audio",
    "importExport.dialog.srtExportSectionTitle": "SRT export",
    "importExport.dialog.vttExportSectionTitle": "VTT export",
    "importExport.dialog.subtitleTargetGroupAriaLabel": "Which subtitles to export",
    "importExport.dialog.lossyWarningAriaLabel": "Lossy format warning",
    "importExport.dialog.lossyWarningText":
      "This format is lossy — inline markup, paragraph structure, and some metadata will not " +
      "round-trip back to the original format.",
    "importExport.dialog.advanced": "Advanced",
    "importExport.dialog.advancedFormatsAriaLabel": "Advanced export formats",
    "importExport.dialog.whatThisLoses": "What this loses:",
    "importExport.dialog.plainTextDumpDetail":
      "Every translated segment, one per line — for quick content extraction. {whatThisLoses} " +
      "footnotes, cross-references, poetry layout, headings, paragraph markers, bold/italic " +
      "character markup, back-translations, validation state, and untranslated segments. Not " +
      "suitable for re-import.",
    "importExport.dialog.prefixWithRef": "Prefix each line with canonical ref (e.g. {example})",
    "importExport.dialog.downloadOriginalUnchanged": "Download original unchanged",
    "importExport.dialog.repairByReimporting": "Repair a copy",
    "importExport.dialog.repairingIdmlCopy": "Repairing a copy of {fileName}…",
    "importExport.dialog.repairIdmlCopyDone": "Created {fileName}. The original file was left unchanged.",
    "importExport.dialog.repairIdmlCopyDoneUnmatched": plural({
      one: "Created {fileName}. {count} translation could not be paired and stayed on the original file.",
      other: "Created {fileName}. {count} translations could not be paired and stayed on the original file.",
    }),
    "importExport.dialog.repairIdmlCopyNeedsOriginal": "This file has no original IDML package to repair from.",
    // An InDesign export that stopped on translations typed as plain text (a
    // linked file translated before it carried the IDML contract). The progress
    // line while the placement runs is importExport.upload.aligningIdmlStyles.
    "importExport.dialog.idmlTranslationsNotPlaced": plural({
      one:
        "{count} translation in this file is not in the InDesign style runs yet, so the " +
        "translated file cannot be built. Placing it saves it as a draft: if it was validated, " +
        "it will need validating again.",
      other:
        "{count} translations in this file are not in the InDesign style runs yet, so the " +
        "translated file cannot be built. Placing them saves each one as a draft: validated " +
        "lines will need validating again.",
    }),
    "importExport.dialog.idmlTranslationsNotPlacedKeep": plural({
      one:
        "{count} translation in this file is not in the InDesign style runs yet, so the " +
        "translated file cannot be built. Placing it moves the same words into the runs: " +
        "a validated line stays validated.",
      other:
        "{count} translations in this file are not in the InDesign style runs yet, so the " +
        "translated file cannot be built. Placing them moves the same words into the runs: " +
        "validated lines stay validated.",
    }),
    "importExport.dialog.placeIdmlTranslations": "Place translations",
    "importExport.dialog.placingIdmlTranslations": "Checking the translations in {fileName}…",
    "importExport.dialog.placedIdmlTranslations": plural({
      one:
        "{count} translation in {fileName} was placed into the style runs and is a draft to " +
        "check again. Download the file again.",
      other:
        "{count} translations in {fileName} were placed into the style runs and are drafts to " +
        "check again. Download the file again.",
    }),
    "importExport.dialog.placedIdmlTranslationsKept": plural({
      one:
        "{count} translation in {fileName} was placed into the style runs. Its validation is " +
        "unchanged. Download the file again.",
      other:
        "{count} translations in {fileName} were placed into the style runs. Their validation " +
        "is unchanged. Download the file again.",
    }),
    "importExport.dialog.placedIdmlTranslationsMixed":
      "The translations in {fileName} were placed into the style runs: {kept} stay validated, " +
      "and {drafts} were saved as drafts to check. Download the file again.",
    "importExport.dialog.placedIdmlTranslationsManual": plural({
      one:
        "{count} translation in {fileName} could not be placed automatically and is marked " +
        "for Align styles. Align it, then download again.",
      other:
        "{count} translations in {fileName} could not be placed automatically and are marked " +
        "for Align styles. Align them, then download again.",
    }),
    "importExport.dialog.placeIdmlTranslationsFailed": "Could not place the translations in {fileName}: {message}",
    "importExport.dialog.lossyVerseCount": plural({
      one: "{count} verse contained footnotes, poetry, or character markers in the source USFM — its structure is replaced by plain translated text.",
      other: "{count} verses contained footnotes, poetry, or character markers in the source USFM — their structure is replaced by plain translated text.",
    }),
    "importExport.dialog.fidelityWarningsHeader": plural({
      one: "{count} segment lost inline formatting in this export",
      other: "{count} segments lost inline formatting in this export",
    }),
    "importExport.dialog.andMore": "…and {count} more",
    // AQU-2539: a Word export lists the paragraphs where words with their own
    // look (bold, italic, a highlight…) were changed by the translation.
    "importExport.dialog.lookLostHeader": plural({
      one: "In {count} paragraph, some words lost their bold, italic or other look because the translation changed them.",
      other: "In {count} paragraphs, some words lost their bold, italic or other look because the translation changed them.",
    }),
    "importExport.dialog.exportAgain": "Export again",

    // — Export dialog: handleExport status messages —
    "importExport.status.exporting": "Exporting…",
    "importExport.status.downloadingCount": "Downloading {done}/{total}…",
    "importExport.status.exportedFilesCount": plural({ one: "Exported {count} file", other: "Exported {count} files" }),
    "importExport.status.skippedOlderImports": "skipped {count} (older imports — re-import to enable)",
    "importExport.status.exportedFile": "Exported {fileName}",
    "importExport.status.fetchingOriginalDocument": "Fetching original document…",
    "importExport.status.fetchingOriginalPresentation": "Fetching original presentation…",
    "importExport.status.injectingTranslations": "Injecting translations…",
    "importExport.status.downloadedNoTranslations": "Downloaded {fileName} (no translations to inject — downloaded original structure)",
    "importExport.status.downloadedParagraphsTranslated": plural({
      one: "Downloaded {fileName} ({count} paragraph translated)",
      other: "Downloaded {fileName} ({count} paragraphs translated)",
    }),
    // AQU-525: JSON round-trip counts values, not paragraphs.
    "importExport.status.downloadedJsonValuesTranslated": plural({
      one: "Downloaded {fileName} ({count} value translated)",
      other: "Downloaded {fileName} ({count} values translated)",
    }),
    "importExport.status.validatingProtectedTranslations": "Validating protected translations…",
    "importExport.status.downloadedIdmlUnchanged": "Downloaded {fileName} (no translations — original file returned unchanged)",
    // A file whose source a link replaced keeps the lines only it had; their
    // paragraphs are not in the linked package, so the export leaves them out.
    "importExport.status.idmlLinesLeftOut": plural({
      one: "{count} translated line is not part of this IDML package and was left out: {labels}",
      other: "{count} translated lines are not part of this IDML package and were left out: {labels}",
    }),
    "importExport.status.decodingAudio": "Decoding audio…",
    "importExport.status.decodingCount": "Decoding {done}/{total}…",
    "importExport.status.exportedAudioByCharacter": "Exported audio by character",
    "importExport.status.exportedAudioByCharacterWithSkipped": plural({
      one: "Exported audio by character ({count} clip skipped)",
      other: "Exported audio by character ({count} clips skipped)",
    }),
    "importExport.status.chooseSkeletonFirst": "Choose the original SDBH-<lang>.XML file as the skeleton first.",
    "importExport.status.stillLoadingCells": "Still loading file cells, please wait…",
    "importExport.status.couldNotLoadProject": "Couldn't load the complete project: {message}",
    "importExport.status.noLexMeaningEntries": "No LEXMeaning entries found — is that file a MARBLE SDBH XML edition?",
    "importExport.status.reinjectedTranslations": "Reinjected {translations} translations into {senses} senses",
    "importExport.status.glossWarnings": plural({
      one: " — {count} gloss warning, check semicolons",
      other: " — {count} gloss warnings, check semicolons",
    }),
    "importExport.status.downloadedMetadataCsvRows": plural({
      one: "Downloaded {fileName} ({count} row)",
      other: "Downloaded {fileName} ({count} rows)",
    }),
    "importExport.status.buildingZip": "Building zip for {count} files…",
    // AQU-2183: the whole-project HTML zip reports two independent counts, so
    // the skipped half is its own phrase, appended only when something was.
    "importExport.status.exportedHtmlBooks": plural({
      one: "Exported {count} book as HTML",
      other: "Exported {count} books as HTML",
    }),
    "importExport.status.skippedNonBookFiles": plural({
      one: ", skipped {count} file that isn't a USFM book",
      other: ", skipped {count} files that aren't USFM books",
    }),
    "importExport.status.downloadedFilesCount": plural({ one: "Downloaded {count} file", other: "Downloaded {count} files" }),
    "importExport.status.downloadedFile": "Downloaded {fileName}",
    // AQU-2488 (fifth review, Nov 10): the character sheets' and the project
    // report's messages, which were written into the Export window, through
    // the catalogue.
    "importExport.status.characterSheetsNoCues":
      "This file has no audio cues imported, so there is only one character sheet and nothing to reconcile.",
    "importExport.status.buildingCharacterSheets": "Building the sheets…",
    "importExport.status.reportNoSubtitleFiles": "No subtitle files in this project to report on.",
    "importExport.status.reportReadingProject": "Reading the project…",
    "importExport.status.reportReadingFile": "Reading {fileName} ({done}/{total})…",
    "importExport.status.reportNoneReadable": plural({
      one: "The {count} file could not be read: {reason}.",
      other: "None of the {count} files could be read: {reason}.",
    }),
    "importExport.status.reportNoneReadableNoReason": plural({
      one: "The {count} file could not be read.",
      other: "None of the {count} files could be read.",
    }),
    "importExport.status.reportedFiles": plural({ one: "Reported {count} file", other: "Reported {count} files" }),
    "importExport.status.reportFilesUnreadable": plural({
      one: "{count} could not be read, and the report says which",
      other: "{count} could not be read, and the report says which",
    }),
    "importExport.status.exportFailed": "Export failed.",
    "importExport.errors.originalMissing":
      "Original isn't in storage. Re-import to restore it.",

    // — Thrown-error triage: src/lib/import.ts (AQU-832 wave 3 error sweep) —
    // These are messages parser/upload helpers throw that reach the user
    // verbatim via a panel's `catch (err) { setError(err.message) }`. Keyed
    // via the standalone t() since import.ts runs outside React.
    "importExport.errors.ebibleEmptyCorpus":
      "\"{title}\" is not available for download. The eBible corpus file exists but contains no " +
      "text — this translation may be restricted due to copyright.",
    "importExport.errors.noImportableContent": "{fileName} did not contain any content the {fileType} importer could read.",
    "importExport.errors.sandboxFallbackFailed": "{primary}. AI-assisted import also failed: {fallback}",
    "importExport.errors.importCouldNotPublish": "Import could not publish any files: {reason}",
    "importExport.errors.emptyFile": "{fileName} is empty.",
    "importExport.errors.filesTooLarge": "This is too large to import. The limit is {limit} MB.",
    "importExport.errors.oneFileTooLarge": "One of the files in this import is too large. The limit is {limit} MB for each file.",
    "importExport.errors.tooManyFiles": "This import holds too many files. The limit is {limit}.",
    "importExport.errors.archiveUnsafe": "This file is damaged or was not packed safely, so it was not imported. Export it again, then try the new copy.",
    "importExport.errors.bibleLibraryUnavailable": "The Bible library could not be reached, or it is limiting downloads. Wait a minute, then try again.",
    "importExport.errors.bibleNotInLibrary": "This translation was not found in the eBible Corpus.",
    "importExport.errors.youTubeLinkNeeded": "Enter a YouTube video link.",
    "importExport.errors.linkedVideoNameNeeded": "Give the video a name.",
    "importExport.errors.captionFileNeeded": "Choose a VTT, SRT or SBV caption file.",
    "importExport.errors.captionsHaveNoText": "The caption export contains no timed text.",
    "importExport.errors.captionFileNameNeeded": "Give the caption export a file name.",
    "importExport.errors.trackNameNeeded": "Enter a track name.",
    "importExport.errors.trackNeeded": "Choose the track to overwrite.",
    "importExport.errors.driveDidNotOpen": "Google Drive did not open. Check your connection and try again.",
    "importExport.errors.driveSignInFailed": "Google sign-in was not completed. Try again.",
    "importExport.errors.driveFolderFailed": "That Google Drive folder could not be opened. Try again.",
    "importExport.errors.driveFileFailed": "{fileName} could not be downloaded from Google Drive. Try again.",
    "importExport.errors.driveTooManyFiles": "That selection contains more than {limit} files. Pick a smaller folder or select files directly.",
    "importExport.errors.driveSheetsUnsupported": "Google Sheets aren't supported yet — download as .xlsx and upload it instead.",
    "importExport.errors.driveSlidesUnsupported": "Google Slides aren't supported yet — download as .pptx and upload it instead.",
    "importExport.errors.driveTypeUnsupported": "This Google file type can't be imported.",
    "importExport.errors.fileTypeUnsupported": "Unsupported file type ({extension}).",
    "importExport.errors.fileTypeUnknown": "Unsupported file type.",
    "importExport.errors.unsupportedFileTypeSignIn": "Unsupported file type: {fileName}. Sign in to use AI-assisted format detection.",
    "importExport.errors.obsListFailed": "Failed to list Open Bible Stories content.",
    "importExport.errors.importCancelled": "Import canceled",
    "importExport.errors.obsDownloadIncomplete": "Open Bible Stories download was incomplete: {files}. Nothing was imported.",
    "importExport.errors.obsNoFilesDownloaded": "No OBS story files could be downloaded",
    "importExport.errors.obsNoFrames": "Open Bible Stories downloaded but produced no frames — check the source.",
    "importExport.errors.helloaoNoVerses": "\"{title}\" downloaded but produced no verses — check the book selection and try again.",
    "importExport.errors.maculaNoVerses": "Macula file parsed but no verses were found — check the file format.",
    "importExport.errors.tnNoValidRows":
      "TN file parsed but no valid note rows were found — check that the first three columns are book, chapter, and verse.",
    "importExport.errors.tnNoValidRowsWithSkipped": plural({
      one:
        "TN file parsed but no valid note rows were found — check that the first three columns are " +
        "book, chapter, and verse. ({count} row skipped due to missing canonical reference)",
      other:
        "TN file parsed but no valid note rows were found — check that the first three columns are " +
        "book, chapter, and verse. ({count} rows skipped due to missing canonical reference)",
    }),
    "importExport.errors.tnFileNameHoldsBooks":
      "The file name holds more than one book ({books}), so the notes can't be filed under one. " +
      "Rename the file so it names one book, such as {example}.",
    "importExport.errors.tnFileNameNoBook":
      "The file name doesn't give the book the way unfoldingWord names its files. Rename the file to name one book, such as tn_GEN.tsv.",
    "importExport.errors.biblicaExpectsIdml": "Biblica study notes import expects an InDesign .idml package.",
    "importExport.errors.biblicaNoStudyNotes":
      "{fileName} parsed successfully but contained no study notes. Biblica notes live in \"intro:*\" paragraph styles — check that this is the notes document.",
    "importExport.errors.invalidIdmlPackage": "{fileName} is not a valid IDML package. IDML files are ZIP archives and start with \"PK\".",
    "importExport.errors.mediaFileTooLarge": "{fileName} is larger than {limit}, so it can't be imported. Save a smaller copy and import that.",
    "importExport.errors.couldNotDecodeAudio":
      "Couldn't decode {fileName} — the file may be corrupt or in an unsupported codec. Try re-exporting it as MP3 or WAV.",
    "importExport.errors.notAParatextProject":
      "That doesn't look like a Paratext project — no Settings.xml (or .ssf) with USFM books was found.",
    // AQU-2551: a PDF the import refuses (question 56). Never sent to the AI
    // sandbox, which cannot do better on these.
    "importExport.errors.pdfScanned": "This PDF is a scanned image. It has no text to import.",
    "importExport.errors.pdfEmpty": "This PDF has no text.",
    "importExport.errors.pdfPassword": "This PDF is password-protected. Remove the password and import it again.",
    "importExport.errors.pdfUnreadable": "This file could not be read as a PDF.",
    "importExport.errors.pdfReaderFailed": "Aquilla could not start its PDF reader. Reload the page and import the PDF again.",
    "importExport.errors.pdfReaderSlow": "Aquilla's PDF reader took too long to load. Check your connection, then import the PDF again.",
    // AQU-2836: an upload (Knowledge Base) stalled, nothing moving for 30 s, or
    // ran past 10 minutes. Kept here, beside the other upload errors, so it can
    // ship in English before its translations.
    "importExport.errors.uploadTooSlow":
      "The connection is too slow for this file right now. Try again on a better connection.",
    // AQU-2551: the server no longer reads PDFs; the app reads them. Seen only
    // when a page from before that change sends a PDF to the server.
    "importExport.errors.pdfServerRefused": "Reload the page, then add this PDF again.",
    // AQU-2838: an old iPad or a slow laptop can run out of time on an
    // ordinary long PDF, so the message does not only blame the file.
    "importExport.errors.pdfTooComplex":
      "This PDF took too long to read. It may be very complex, or this device may be too slow for it. Try it on a faster computer, or save it again from the program that made it.",

    // — Import preview notices: src/lib/import.ts — non-fatal, shown in the
    //   PreviewPanel's "Review before importing" list alongside the row count
    //   badge. Keyed via the standalone t() since import.ts runs outside React.
    "importExport.notices.basicParserFallback":
      "Aquilla could not verify this structured layout with AI, so it used the basic parser. Check " +
      "the preview carefully before importing.",
    "importExport.notices.subtitleShortFormTimestamps": plural({
      one:
        "{count} cue time left out the hours (01:03.209) and was read as minutes and seconds. " +
        "Check that cue's wording in the preview.",
      other:
        "{count} cue times left out the hours (01:03.209) and were read as minutes and seconds. " +
        "Check those cues' wording in the preview.",
    }),
    "importExport.notices.subtitleCuesUnreadable": plural({
      one: "{count} cue time could not be read, so its wording is not in this import.",
      other: "{count} cue times could not be read, so their wording is not in this import.",
    }),
    // AQU-2551: a PDF with some scanned pages imports its text pages.
    "importExport.notices.pdfImageOnlyPages": plural({
      one: "Page {pages} is a scanned image with no text, so it is not in this import.",
      other: "Pages {pages} are scanned images with no text, so they are not in this import.",
    }),

    // — Frames written as hundredths (AQU-2197): src/components/import/
    //   FramesAsHundredthsNotice.tsx, in the import preview. A subtitle file
    //   whose every cue time is a video frame number written as hundredths of
    //   a second, with the choice to fix it or keep it. The frame rate is
    //   worked out (the linked film's, else the frame numbers'), never asked.
    "importExport.framesAsHundredths.warning":
      "This file's times look like video frame numbers written as hundredths of a second, " +
      "so lines may start up to 0.7 s early.",
    "importExport.framesAsHundredths.infoLabel": "Why these times look wrong",
    "importExport.framesAsHundredths.explain":
      "Film and video tools write times as timecode, where the last part is a frame number: " +
      "00:01:06:15 is frame 15 of that second. A converter that forgets the frame rate writes " +
      "that frame as hundredths of a second, 00:01:06.150, instead of the real time, 00:01:06.625 " +
      "at 24 frames a second. Every time in this file looks like that: always in steps of ten, " +
      "and never past .{max}0. Fixing reads each one back as the frame it is, at the linked " +
      "film's frame rate when it fits, and otherwise at the usual rate for frame numbers this high.",
    "importExport.framesAsHundredths.fix": "Fix the times",
    "importExport.framesAsHundredths.fixFilm": "Converted at {rate} frames a second, the film's rate.",
    "importExport.framesAsHundredths.fixFrames": "Converted at {rate} frames a second, from the frame numbers.",
    "importExport.framesAsHundredths.fixChosen": "Converted at {rate} frames a second, the rate you picked.",
    "importExport.framesAsHundredths.fixPending": "Checking the film's frame rate…",
    "importExport.framesAsHundredths.otherRate": "Use a different frame rate",
    "importExport.framesAsHundredths.rateLabel": "Frame rate",
    "importExport.framesAsHundredths.keep": "Keep as is",

    // — Manifest normalization warnings: src/lib/import/normalized-manifest.ts —
    //   Per-unit diagnostics attached to NormalizedImportFile.warnings. Not
    //   yet surfaced by any panel (the array is currently read only for its
    //   `.code` tallies) — keyed now via the standalone t() so the text is
    //   ready the moment a review UI reads `.message`, and so it never drifts
    //   from the catalog like every other lib-authored diagnostic here.
    "importExport.manifestWarnings.emptySource": "The unit has no source text.",
    "importExport.manifestWarnings.missingVerseReference":
      "A verse unit has no parseable canonical Scripture reference.",
    "importExport.manifestWarnings.duplicateCanonicalRef":
      "Canonical reference {ref} occurs more than once.",
    "importExport.manifestWarnings.invalidTiming": "Cue end time must be after its start time.",

    // — Thrown-error triage: src/lib/sync/source-upload.ts —
    "importExport.errors.sourceUploadEmpty": "Source upload failed: the original file is empty.",
    // Import map X-D-film-refusal-text: the server's refusal of a film address.
    "importExport.errors.filmRefused":
      "This film couldn't be saved with the file. Only a YouTube video's link, or a film uploaded with this file, can be.",
    "importExport.errors.sourceUploadTooLarge": "Source upload failed: the original file exceeds the {maxSize} limit.",
    "importExport.errors.couldNotGetUploadToken": "Couldn't get an upload token — sign in and try again.",
    "importExport.errors.sourceUploadNetworkFailed": "Source upload failed: {detail}",
    "importExport.errors.sourceUploadRefused": "Source upload failed: {reason}",
    "importExport.errors.sourceUploadFailed": "Source upload failed",
    "importExport.errors.artifactBindingNetworkFailed": "Couldn't attach original file: {detail}",
    "importExport.errors.artifactBindingRefused": "Couldn't attach original file: {reason}",
    "importExport.errors.artifactBindingFailed": "Couldn't attach original file",

    // — Thrown-error triage: src/lib/import.ts target-import apply (AQU-1669) —
    "importExport.errors.unchainableTargetCells": plural({
      one:
        "Import failed: {count} of the {total} selected lines is not ready to receive a translation yet, so nothing was saved. Close and reopen the file so its lines finish loading, then import again.",
      other:
        "Import failed: {count} of the {total} selected lines have no event to chain the " +
        "translation onto, so nothing was saved. Close and reopen the file so its lines " +
        "finish loading, then import again.",
    }),

    // — Thrown-error triage: src/lib/import/cell-size.ts (AQU-990) —
    "importExport.errors.oversizedCells": plural({
      one:
        "Import failed: {count} cell in {fileName} is larger than the {maxSize} per-cell " +
        "limit ({cells}). Split that section in the source document and import again.",
      other:
        "Import failed: {count} cells in {fileName} are larger than the {maxSize} per-cell " +
        "limit ({cells}). Split those sections in the source document and import again.",
    }),
    "importExport.errors.oversizedCellSource": "{label} — source text, {size}",
    "importExport.errors.oversizedCellTarget": "{label} — translation, {size}",
    // No inflected noun to agree with the count, so a single form is correct
    // here rather than a plural() whose English forms would be identical.
    "importExport.errors.oversizedCellsMore": "and {count} more",

    // — Door43 (DCS) sync badge, catalog browser and upstream panel —
    // (importExport.linked.* below is the linked-project upstream-changes
    //  review surface, which is not Door43-specific.)
    "importExport.dcs.anyOwner": "Any owner",
    "importExport.dcs.anySubject": "Any subject",
    "importExport.dcs.applyResyncCheckbox": "I understand removed cells hide their translations.",
    "importExport.dcs.applyResyncConfirmLabel": "Apply re-sync",
    "importExport.dcs.applyResyncConfirmRemovals": plural({
      one: "{count} cell will be removed — translations attached to removed cells will be hidden.",
      other: "{count} cells will be removed — translations attached to removed cells will be hidden.",
    }),
    "importExport.dcs.applyResyncConfirmRepairs": plural({
      one: "{count} cell will be repaired and {created} created.",
      other: "{count} cells will be repaired and {created} created.",
    }),
    "importExport.dcs.applyResyncConfirmTitle": "Apply re-sync?",
    "importExport.dcs.applyResyncEllipsis": "Apply re-sync…",
    "importExport.dcs.badgeAriaLabel": "Door43 source link — open Project settings",
    "importExport.dcs.catalogIntro": "Browse released resources on {link}. Importing pins the project to the " +
      "chosen release; you can pull later changes from the project's settings. " +
      "Bible (USFM) resources import today; more resource types are rolling " +
      "out.",
    "importExport.dcs.catalogSearchFailed": "Catalog search failed",
    "importExport.dcs.checkFailed": "Could not check for updates: {message}",
    "importExport.dcs.checkForUpdates": "Check for updates",
    "importExport.dcs.customOwnerAriaLabel": "Custom owner",
    "importExport.dcs.customOwnerPlaceholder": "…or type any owner (overrides the picker)",
    "importExport.dcs.detachButton": "Detach from upstream",
    "importExport.dcs.detachConfirmCheckbox": "I understand this permanently unlinks the project.",
    "importExport.dcs.detachConfirmDescription": "This project will stop receiving updates from {repo}. Source cells " +
      "become editable. This cannot be undone from here — relinking requires a " +
      "fresh import.",
    "importExport.dcs.detachConfirmTitle": "Detach from upstream?",
    "importExport.dcs.detachFailed": "Detach failed: {message}",
    "importExport.dcs.detachHint": "Permanently unlink this project from {repo} and make source cells " +
      "editable again.",
    "importExport.dcs.importAdvancesNote": "Importing advances the source cells to {ref}. Downstream linked projects " +
      "will show stale flags for the affected cells so translators can review " +
      "them.",
    "importExport.dcs.importChanges": "Import changes",
    "importExport.dcs.importFailed": "Import failed: {message}",
    "importExport.dcs.importRoleRequired": "Maintainer or above required to import upstream changes.",
    "importExport.dcs.importSummary": "Imported: {created} created, {updated} updated, {removed} removed. " +
      "Downstream linked projects will now show stale flags for the changed " +
      "cells.",
    "importExport.dcs.languageCodeAriaLabel": "Language code",
    "importExport.dcs.languageFilterLabel": "Language",
    "importExport.dcs.languageNamePlaceholder": "English, Traditional Han…",
    "importExport.dcs.loadingCatalog": "Loading catalog…",
    "importExport.dcs.noResults": "No released resources match these filters.",
    "importExport.dcs.noResultsHint": "Try a broader language, owner, or subject.",
    "importExport.dcs.notAppliedError": plural({
      one: "{count} change could not be applied. The rest of the import did land, " +
        "but this project is still pinned to its previous version — running it " +
        "again retries just that change.",
      other: "{count} changes could not be applied. The rest of the import did " +
        "land, but this project is still pinned to its previous version — running " +
        "it again retries just those.",
    }),
    "importExport.dcs.notYetSupportedBadge": "Not yet supported",
    "importExport.dcs.ownerFilterLabel": "Owner",
    "importExport.dcs.panelDescription":
      "This project mirrors a Door43 resource. Check for a newer published release and import " +
      "upstream changes into the source.",
    "importExport.dcs.pinnedRefBadge": "pinned {ref}",
    "importExport.dcs.pinTooltip":
      "Source synced from {repo} ({subject}) @ {ref} · imported {imported}. Source cells are managed " +
      "by this link — update or detach in Project settings.",
    "importExport.dcs.repairStaleCursorError": "the upstream link changed while confirming (detached or re-imported in " +
      "another tab). Nothing was applied — run the scan again.",
    "importExport.dcs.resyncButton": "Re-sync content",
    "importExport.dcs.resyncFailed": "Re-sync failed: {message}",
    "importExport.dcs.resyncHint": "Scans the source at the pinned version for cells that were imported " +
      "incorrectly. Nothing is changed until you confirm.",
    "importExport.dcs.resyncNoChanges": "Everything already matches the pinned source.",
    // AQU-1896: a scan that resolved or read none of the project's files checked
    // NOTHING — it must never render as the reassuring "everything matches".
    "importExport.dcs.resyncNoFilesResolved": plural({
      one: "Nothing was checked: this project's {count} source file was not found at the pinned version. It may " +
        "have been renamed or removed upstream, or the source link needs re-importing.",
      other: "Nothing was checked: none of this project's {count} source files were found at the pinned version. " +
        "They may have been renamed or removed upstream, or the source link needs re-importing.",
    }),
    "importExport.dcs.resyncNoFilesRead": plural({
      one: "Nothing was checked: the pinned version lists this project's {count} source file but no longer " +
        "serves it.",
      other: "Nothing was checked: the pinned version lists this project's {count} source files but no longer " +
        "serves any of them.",
    }),
    "importExport.dcs.resyncRemovalWarning": plural({
      one: "{count} cell will be removed — translations attached to it will be hidden.",
      other: "{count} cells will be removed — translations attached to them will be hidden.",
    }),
    "importExport.dcs.resyncRepaired": plural({
      one: "Repaired {count} cell.",
      other: "Repaired {count} cells.",
    }),
    "importExport.dcs.resyncScanSummary": "Scan complete: {repair} to repair, {created} new, {removed} to remove.",
    "importExport.dcs.settingsBlocked": "blocked ({reason})",
    "importExport.dcs.settingsConflict": "conflict — settings changed elsewhere; try again",
    "importExport.dcs.stageFilterLabel": "Stage",
    "importExport.dcs.stageLatest": "Latest (HEAD)",
    "importExport.dcs.stagePreprod": "Pre-release",
    "importExport.dcs.stageProd": "Released (prod)",
    "importExport.dcs.subjectFilterLabel": "Subject",
    "importExport.dcs.syncTokenError": "Could not verify permission to sync this project.",
    "importExport.dcs.trackingHead": "tracking HEAD",
    "importExport.dcs.trackingRelease": "tracking release",
    "importExport.dcs.unsupportedResourceTooltip": "Aquilla can't import this resource type yet.",
    "importExport.dcs.updateAvailable": plural({
      one: "{oldRef} → {newRef}, {count} file changed",
      other: "{oldRef} → {newRef}, {count} files changed",
    }),
    "importExport.dcs.upToDateWith": "Up to date with {ref}.",
    "importExport.linked.acceptAllButton": "Accept as-is ({count})",
    "importExport.linked.acceptButton": "Accept as-is",
    "importExport.linked.awaitingTranslationBadge": "awaiting upstream translation",
    "importExport.linked.checking": "Checking for upstream changes…",
    "importExport.linked.flaggedCount": "{count} flagged",
    "importExport.linked.loadError": "Couldn't load upstream changes right now.",
    "importExport.linked.nothingFlagged": "Nothing flagged — this project is current with its upstream source.",
    "importExport.linked.removedUpstreamBadge": "removed upstream",
    "importExport.linked.repinRoleRequired": "Reviewer or above required to accept a change; project lead required to " +
      "accept in bulk.",
    "importExport.linked.selectForBulkAriaLabel": "Select {cell} to accept in bulk",
    "importExport.linked.skippedRetranslatedBadge": "skipped — retranslated since",
    "importExport.linked.syncBatchHeading": "Sync batch — {date}",
    "importExport.linked.syncTokenError": "could not verify permission to sync this project",
    "importExport.linked.tombstonedLine": "This line was removed upstream.",
    "importExport.linked.tombstonedTranslationKept": "Its translation is kept: {translation}",

    // — import-panels batch —
    "importExport.columnMapping.castColumnLabel": "Cast / character",
    "importExport.columnMapping.columnFallbackName": "Column {index}",
    "importExport.columnMapping.createModeHint": "Tell us which column contains each piece of data. Only \"Source text\" is " +
      "required.",
    "importExport.columnMapping.endColumnLabel": "End timestamp",
    "importExport.columnMapping.firstRowIsHeader": "First row is a header",
    "importExport.columnMapping.ignoreOption": "— ignore —",
    "importExport.columnMapping.labelColumnLabel": "Cell label / ref",
    "importExport.columnMapping.mapColumns": "Map columns",
    "importExport.columnMapping.previewRowsHeading": plural({
      one: "Preview (first {count} data row)",
      other: "Preview (first {count} data rows)",
    }),
    "importExport.columnMapping.sourceColumnLabel": "Source text",
    "importExport.columnMapping.startColumnLabel": "Start timestamp",
    "importExport.columnMapping.tableStartLabel": "Table starts at",
    "importExport.columnMapping.targetColumnLabel": "Target translation",
    "importExport.columnMapping.targetModeHint": "Pick the column with the translations. Map a ref column to match by " +
      "reference, start and end timestamps to match by timing, or the source text column to pair rows with lines " +
      "by their source. With none of these, rows match lines in order.",
    "importExport.columnMapping.typeColumnLabel": "Content type",
    "importExport.errors.failedToParseFile": "Failed to parse file",
    "importExport.fileTarget.acceptedFormats": "TXT, DOCX, MD, HTML, PPTX, IDML, USFM, USX, PO, XLIFF, TMX, Java " +
      "properties, CSV, TSV, XLSX, VTT, SRT, or SBV",
    "importExport.fileTarget.backToColumnMapping": "Back to column mapping",
    "importExport.fileTarget.backToSheetList": "Back to sheet list",
    "importExport.fileTarget.description": "Fills this file's target column from a translation: a text or Word " +
      "file, USFM, a spreadsheet, subtitles, and more. Source text is never changed. You'll review every match " +
      "before anything is saved.",
    "importExport.fileTarget.dropZoneHint": "Drop a file here, or",
    "importExport.fileTarget.laneLabel": "Fill which language lane",
    "importExport.fileTarget.laneHint":
      "The translations go into this language lane. Choosing another one opens it in the editor.",
    "importExport.fileTarget.laneLoading":
      "Opening this language lane… you can choose a file in a moment.",
    "importExport.fileTarget.noCuesInSubtitle": "No subtitle cues found in this file.",
    "importExport.fileTarget.noCuesInVtt": "No cues found in this VTT file.",
    "importExport.fileTarget.noVersesInUsfm": "No verses found in this USFM file.",
    "importExport.fileTarget.versesNeedReferences": "The open file's lines are verses, which a translation fills by " +
      "reference. Import the translation as USFM, or as a spreadsheet with a reference column.",
    "importExport.fileTarget.title": "Import target translations into \"{fileName}\"",
    // AQU-1673 — "Import as proposals": the same mapping/review flow, but the
    // values land as staged proposals behind the approval gate.
    "importExport.proposals.explainer": "These translations will be staged as proposals for review — " +
      "nothing is written to the file until someone approves them.",
    "importExport.proposals.directExplainer": "These translations are written straight into the file as " +
      "committed text.",
    "importExport.proposals.notStaged": "The proposals could not be staged for review (status: {status}). Nothing was written.",
    "importExport.proposals.tooMany": "This would propose {count} cells, more than the {max} a single review can " +
      "show. Narrow the selection (or import in smaller files) so the reviewer can see every proposal.",
    "importExport.proposals.nothingToStage": "Every selected row already matches the current translation, so " +
      "there is nothing to propose.",
    "importExport.proposals.staged": plural({
      one: "{count} proposal staged for review.",
      other: "{count} proposals staged for review.",
    }),
    "importExport.proposals.skippedUnchanged": plural({
      one: "{count} row skipped — already matches the current translation.",
      other: "{count} rows skipped — already match the current translation.",
    }),
    "importExport.fileTarget.unsupportedFileType": "Unsupported file type. Use a text or Word file, USFM, a " +
      "spreadsheet, subtitles, or another type listed above.",
    "importExport.paired.applyingTargets": "Applying target translations to cells.",
    "importExport.paired.description": "Upload a CSV or XLSX file where each row has both source and target " +
      "text. Rows are matched to existing source cells by canonical reference.",
    "importExport.paired.title": "Import paired source + target",
    "importExport.preview.aiAssistedStructure": "AI-assisted structure",
    "importExport.preview.commitFailed": "Import failed: {error}",
    "importExport.preview.confidencePercent": "{percent}% confidence",
    "importExport.preview.confirmImport": "Confirm import",
    "importExport.reimport.title": "Re-import {name}",
    "importExport.reimport.oneFile": "Choose one file to re-import.",
    "importExport.reimport.oneDocument": "Re-import takes one document, not a project or a set of books.",
    "importExport.reimport.mediaCannotReplace": "{fileName} is a recording or film, so it can't replace what's in {name}. You can bring it in as a new file instead.",
    "importExport.reimport.importMediaAsNew": "Import as a new file",
    "importExport.reimport.update": "Update this file",
    "importExport.reimport.updatedCopy": "Make updated copy",
    "importExport.reimport.blankCopy": "Make a blank copy",
    "importExport.reimport.nameUpdated": "updated",
    "importExport.reimport.nameBlank": "blank",
    "importExport.reimport.hint": "Translations already in the file are kept. A changed source line is marked for review until it is validated.",
    "importExport.reimport.added": plural({
      one: "{count} cell added",
      other: "{count} cells added",
    }),
    "importExport.reimport.updated": plural({
      one: "{count} cell updated",
      other: "{count} cells updated",
    }),
    "importExport.reimport.missing": plural({
      one: "{count} cell no longer in the file",
      other: "{count} cells no longer in the file",
    }),
    "importExport.reimport.updateHidesMissing": plural({
      one: "Update this file hides the {count} cell that is no longer in the file, along with its translation.",
      other: "Update this file hides the {count} cells that are no longer in the file, along with their translations.",
    }),
    "importExport.reimport.analysis": "Analysis",
    "importExport.reimport.noChanges": "Nothing in this file has changed.",
    "importExport.reimport.more": plural({
      one: "{count} more",
      other: "{count} more",
    }),
    "importExport.preview.epubChaptersTitle": "Chapters in this book",
    "importExport.preview.epubRoleChapter": "Chapter",
    "importExport.preview.epubRoleNavigation": "Table of contents",
    "importExport.preview.epubRoleCover": "Cover",
    "importExport.preview.epubRoleNotes": "Notes",
    "importExport.preview.epubRoleEmpty": "No text",
    "importExport.preview.includeEpubMember": "Include {title}",
    "importExport.preview.headerSummary": "Preview — {cells} across {files}",
    "importExport.preview.instructions": "Review what will be imported, then click Confirm import to upload.",
    "importExport.preview.needsCarefulReview": "Needs careful review",
    "importExport.preview.recipeNote": "Recipe: {name}. The original is preserved; translated round-trip is not " +
      "yet verified.",
    "importExport.preview.reviewBeforeImporting": "Review before importing",
    "importExport.preview.structuralContentAriaLabel": "Structural content",
    "importExport.review.stageProposalCount": plural({
      one: "Propose {count} cell",
      other: "Propose {count} cells",
    }),
    // ── USFM structure findings (AQU-1731) ──────────────────────────────
    // Paratext parity for its "Chapter/Verse Numbers" and "Markers" checks.
    // `{detail}` is raw file content — a marker token (`\\f`) or a number —
    // interpolated as data and never translated. The ref the problem came from
    // is rendered beside the message as monospace chrome, not inside it, so
    // these sentences stay ref-free and reusable.
    "importExport.usfmStructure.heading": "Structure problems found in this file",
    "importExport.usfmStructure.more": plural({
      one: "… {count} more problem",
      other: "… {count} more problems",
    }),
    "importExport.usfmStructure.chapterDuplicate": "This chapter number appears more than once",
    "importExport.usfmStructure.chapterMissing": "No chapter with this number in the file",
    "importExport.usfmStructure.chapterOutOfOrder": "Chapter out of order ({detail})",
    "importExport.usfmStructure.chapterInvalid": "Chapter marker has no usable number ({detail})",
    "importExport.usfmStructure.verseDuplicate": "This verse number appears more than once ({detail})",
    "importExport.usfmStructure.verseMissing": "No verse with this number in the chapter",
    "importExport.usfmStructure.verseOutOfOrder": "Verse out of order ({detail})",
    "importExport.usfmStructure.verseInvalid": "Verse marker has no usable number ({detail})",
    "importExport.usfmStructure.verseOutsideChapter": "Verse marker before the first chapter ({detail})",
    "importExport.usfmStructure.markerUnknown": "Unrecognized marker {detail}",
    "importExport.usfmStructure.markerUnclosed": "Marker {detail} is never closed",
    "importExport.usfmStructure.markerUnopened": "End marker {detail} has no opening marker",
    "importExport.usfmStructure.markerLevelMixed": "Mixed marker levels in one file ({detail})",
    "importExport.usfmStructure.markerAfterChapter":
      "Marker {detail} belongs in the file header, before the first chapter",
    "importExport.review.alreadyThereCount": plural({
      one: "{count} already there",
      other: "{count} already there",
    }),
    "importExport.review.brokenTimecodeCount": plural({
      one: "{count} broken timecode",
      other: "{count} broken timecodes",
    }),
    "importExport.review.conflictCount": plural({
      one: "{count} conflict",
      other: "{count} conflicts",
    }),
    "importExport.review.deselectAll": "Deselect all",
    "importExport.review.frameRateAdjusted": plural({
      one: "Frame rate adjusted (lines up {count} more)",
      other: "Frame rate adjusted (lines up {count} more)",
    }),
    "importExport.review.importCellCount": plural({
      one: "Import {count} cell",
      other: "Import {count} cells",
    }),
    "importExport.review.looseFitWarning": "Many cues cover only part of their lines. Check the pairings.",
    "importExport.review.elsewhere": "This file is for {incoming}; the open file is {file}.",
    "importExport.review.elsewhereNoReferences": "This file is for {incoming}; the open file's lines have no verse " +
      "references.",
    "importExport.review.matchedCount": plural({
      one: "{count} matched",
      other: "{count} matched",
    }),
    "importExport.review.toCheckCount": plural({
      one: "{count} to check",
      other: "{count} to check",
    }),
    "importExport.review.rowNumber": "Row {number}",
    "importExport.review.cueNumber": "Cue {number}",
    "importExport.review.orderMatchWarning": "Matched in order, not by reference or timing. Check each row's source text.",
    "importExport.review.orderMatchLinesUntimedCues": "The open file's lines have no timings, so cues were matched in " +
      "order. Check each cue's source text.",
    "importExport.review.orderMatchLinesUntimedRows": "The open file's lines have no timings, so rows were matched in " +
      "order. Check each row's source text.",
    "importExport.review.orderMatchRowsUntimed": "Some rows have no timing, so every row was matched in order. Check " +
      "each row's source text.",
    "importExport.review.countMismatchRows": "Rows in this file: {rows}. Lines in the open file: {lines}. If a row was " +
      "added or left out, every row after it is on the wrong line.",
    "importExport.review.countMismatchCues": "Cues in this file: {rows}. Lines in the open file: {lines}. If a cue was " +
      "added or left out, every cue after it is on the wrong line.",
    "importExport.review.countMismatchParagraphs": "Paragraphs in this file: {rows}. Paragraphs in the open file: " +
      "{lines}. If a paragraph was added or left out, every paragraph after it is on the wrong lines.",
    "importExport.review.reasonBackwardsTimecode": "Timecode ends before it starts",
    "importExport.review.reasonLostItsLine": "Lost its line to another cue",
    "importExport.review.reasonNoLineInReach": "No line within reach",
    "importExport.review.reasonNoReference": "No reference",
    "importExport.review.reasonRefNotInFile": "No line has this reference",
    "importExport.review.reasonRefRepeated": "This reference appears twice",
    "importExport.review.reasonBridgeOverSeparateLines": "Covers verses {first}–{last}, which are separate lines here",
    "importExport.review.reasonPartOfBridgedLine": "Verses {first}–{last} are one line here",
    "importExport.review.replacesExisting": "Replaces: {text}",
    "importExport.review.rowAlreadyThere": "Already there",
    "importExport.review.rivalHeading": "Also fits this line",
    "importExport.review.rivalNotPlaced": "Not placed",
    "importExport.review.rivalOnLine": "Now on: {source}",
    "importExport.review.rowContestedPill": "Contested",
    "importExport.review.rowSharedTiming": "Same timing as another cue — check which is which",
    "importExport.review.rowSharedTimingPill": "Same timing",
    "importExport.review.rowTimingDiffers": "Timing differs",
    "importExport.review.rowSourceDiffersPill": "Source differs",
    "importExport.review.rowSourceDiffers": "This row's source text doesn't match the line it was paired with",
    "importExport.review.rowBridgedPill": "Bridged verses",
    "importExport.review.rowBridged": "The uploaded file joins verses {first}–{last} into one translation, but this file keeps them as separate lines. The whole text goes on verse {first}; the rest of the range gets no text of its own.",
    "importExport.review.rowSharedOutPill": "Shared out",
    "importExport.review.rowSharedOut": "Shared out over this paragraph's lines: check where the sentences fall",
    "importExport.review.rowSharedOutShort": "Shared out over this paragraph's lines, but the translation is " +
      "shorter than its lines, so the last ones stay empty: check it",
    "importExport.review.rowSameAsSource": "Same as the source",
    "importExport.review.rowIncomingSource": "Source in this row: {text}",
    "importExport.review.rowWrittenAs": "as written: {ref}",
    "importExport.review.sourceAligned": "Paired with lines by source text. Rows whose source doesn't match their " +
      "line are left unticked.",
    "importExport.review.reasonSourceNotInFile": "No line has this source text",
    "importExport.review.showAll": "All {count}",
    "importExport.review.showFilterAriaLabel": "Which rows to show",
    "importExport.review.showToCheck": "To check {count}",
    "importExport.review.skippedCueCount": plural({
      one: "{count} cue skipped (empty or unreadable)",
      other: "{count} cues skipped (empty or unreadable)",
    }),
    "importExport.review.swap": "Swap",
    "importExport.review.matching": "Matching lines…",
    "importExport.review.offsetEarlier": plural({
      one: "Shift timings {amount} earlier (lines up {count} more)",
      other: "Shift timings {amount} earlier (lines up {count} more)",
    }),
    "importExport.review.offsetEarlierWithRate": plural({
      one: "Shift timings {amount} earlier and adjust frame rate (lines up {count} more)",
      other: "Shift timings {amount} earlier and adjust frame rate (lines up {count} more)",
    }),
    "importExport.review.offsetLater": plural({
      one: "Shift timings {amount} later (lines up {count} more)",
      other: "Shift timings {amount} later (lines up {count} more)",
    }),
    "importExport.review.offsetLaterWithRate": plural({
      one: "Shift timings {amount} later and adjust frame rate (lines up {count} more)",
      other: "Shift timings {amount} later and adjust frame rate (lines up {count} more)",
    }),
    "importExport.review.title": "Review matches",
    "importExport.review.uncoveredCellCount": plural({
      one: "{count} cell not covered",
      other: "{count} cells not covered",
    }),
    "importExport.review.uncoveredListTitle": "Lines left without a translation",
    "importExport.review.uncoveredSourceCellCount": plural({
      one: "{count} source cell not covered",
      other: "{count} source cells not covered",
    }),
    "importExport.review.unmatchedListTitle": "Cues that didn't find a line",
    "importExport.review.unmatchedRowsListTitle": "Rows that didn't find a line",
    "importExport.review.unmatchedVersesListTitle": "Verses that didn't find a line",
    "importExport.review.unmatchedRowCount": plural({
      one: "{count} unmatched row",
      other: "{count} unmatched rows",
    }),
    "importExport.review.unmatchedCueCount": plural({
      one: "{count} unmatched cue",
      other: "{count} unmatched cues",
    }),
    "importExport.review.unmatchedVerseCount": plural({
      one: "{count} unmatched verse",
      other: "{count} unmatched verses",
    }),
    "importExport.spreadsheet.acceptedFormats": "CSV, TSV, or XLSX",
    "importExport.spreadsheet.description": "Upload a CSV or XLSX file. You will map columns (source, target, ref, " +
      "cast, timestamps) before importing.",
    "importExport.spreadsheet.dropZoneHint": "Drop a CSV or XLSX file here, or",
    "importExport.spreadsheet.legacyXlsUnsupported": "Legacy .xls workbooks are not supported. Save the file as .xlsx or CSV " +
      "and try again.",
    "importExport.spreadsheet.noDataRows": "No data rows found after applying the mapping. Check that the source " +
      "column is not empty.",
    "importExport.spreadsheet.noSheetsFound": "No sheets found in XLSX file.",
    "importExport.spreadsheet.selectSheetHint": "This XLSX has multiple sheets. Pick one to import.",
    "importExport.spreadsheet.selectSheetTitle": "Select a sheet",
    "importExport.spreadsheet.selectSheetUnitHint": "This XLSX has multiple sheets — each sheet is one importable unit.",
    "importExport.spreadsheet.sendingCells": "Sending cells to the server.",
    "importExport.spreadsheet.sheetRowCount": plural({
      one: "{count} row",
      other: "{count} rows",
    }),
    "importExport.spreadsheet.sourceUnavailable": "The selected spreadsheet is no longer available",
    "importExport.spreadsheet.title": "Spreadsheet import",
    "importExport.declaredLanguage.laneMismatch":
      "This file says {declared} — you imported into the {lane} language lane.",
    // AQU-1365: the Import dialog's "What are you importing?" choice and its
    // translation path.
    "importExport.intent.groupLabel": "What are you importing?",
    "importExport.intent.source.title": "New source text",
    "importExport.intent.source.description": "Adds new files to translate from.",
    "importExport.intent.translation.title": "A translation",
    "importExport.intent.translation.description": "Target text for a file that's already in this project.",
    "importExport.intent.translation.noFiles": "Add a source text first. A translation goes into a file that's already here.",
    "importExport.translation.destinationLabel": "Which file does it translate?",
    "importExport.translation.destinationPlaceholder": "Choose a file",
    "importExport.translation.searchPlaceholder": "Search files",
    "importExport.translation.noMatches": "No files match.",
    "importExport.translation.fillsLanguage": "It fills the empty lines of the {language} translation. You check every match before anything is saved.",
    "importExport.translation.fillsNoLanguage": "It fills the empty lines of the file's translation. You check every match before anything is saved.",
    "importExport.translation.heldNeedsFile": "Choose the file that {fileName} translates.",
    // AQU-1365 (PR 3 pass): a held upload names its book and offers that
    // book's file; it never moves the import by itself.
    "importExport.translation.heldForBook": "This file is for {book}.",
    "importExport.translation.heldImportInto": "Import into {fileName}",
    "importExport.translation.heldSeveralForBook": "This file is for {book}, and more than one file here is for {book}. Choose the one it translates.",
    "importExport.translation.heldNoFileForBook": "This file is for {book}, but no file here is for {book}. Choose the file it translates.",
    "importExport.translation.removeHeld": "Remove",
    "importExport.translation.continue": "Continue",
    "importExport.translation.oneFileAtATime": "Add one file at a time.",
    "importExport.translation.titleInto": "Import a translation into {fileName}",
    "importExport.translation.opening": "Opening {fileName}…",
    "importExport.translation.openFailed": "Couldn't open {fileName}. Check your connection and try again.",
    "importExport.translation.tryAgain": "Try again",
    "importExport.translation.fileGone": "That file is no longer in this project.",
    "importExport.translation.backToChooser": "Back to choosing a file",
    "importExport.validateOnImport.label": "Mark imported translations as validated",
    "importExport.validateOnImport.hint":
      "Translated text in this import arrives validated by you, so AI drafts can use it as examples right away.",
    "importExport.validateOnImport.blockedRole":
      "Your role cannot validate in this project, so imported translations will arrive unvalidated.",
    "importExport.validateOnImport.blockedAllowlist":
      "You are not one of this project's validators, so imported translations will arrive unvalidated.",
    "importExport.translation.otherWays": "Other ways to bring in a translation",
    "importExport.translation.chooseFileFirst": "Choose the file first.",
    "importExport.translation.fileHasNoLines": "{fileName} has no lines yet, so there is nothing for a translation to fill.",
    // AQU-1673: "Stage as proposals for review" on the translation screen.
    "importExport.translation.titleProposalsInto": "Import a translation into {fileName} as proposals",
    "importExport.translation.proposeForReview": "Stage as proposals for review",
    "importExport.translation.proposeForReviewHint":
      "Each match becomes a proposal waiting for approval. Nothing is written to the file until someone approves it.",
    "importExport.translation.otherWaysWriteDirectly":
      "These write straight into the file. Untick \"Stage as proposals for review\" to use them.",
    "importExport.translationCheck.sameBookTitle": "{book} is already in this project",
    "importExport.translationCheck.languageToo": "It also says it's in {language}, the language you translate into.",
    "importExport.translationCheck.severalSameBook": "{fileName} is for {book}, and this project already has more than one {book}. If it's a translation, choose which file it translates.",
    "importExport.translationCheck.multiBookTitle": "Some of its books are already in this project",
    "importExport.translationCheck.multiBookBody": "{fileName} holds more than one book, and this project already has {books}. A translation goes into one file at a time, so to bring it in as a translation, split it into one file per book first.",
    "importExport.translationCheck.languageTitle": "This looks like a translation",
    "importExport.translationCheck.languageBody": "{fileName} says it's in {language}, the language you translate into. A translation goes into a file that's already in this project.",
    // AQU-1365 review: the check when the upload can't be handed to the
    // translation review (format, another lane), and a Contributor's empty project.
    "importExport.translationCheck.sameBookPlain": "{fileName} is for {book}, and {book} is already in this project.",
    "importExport.translationCheck.severalSameBookPlain": "{fileName} is for {book}, and this project already has more than one {book}.",
    "importExport.translationCheck.formatSourceOnly": "A translation can't be imported from this type of file, so it can only come in as source text.",
    "importExport.translationCheck.otherLane":
      "It says it's in {language}, which this project translates into in another language lane. To " +
      "import it as that translation, switch to that language lane in the editor, then start again " +
      "from Import.",
    "importExport.translationCheck.otherLaneBody":
      "{fileName} says it's in {language}, which this project translates into in another language " +
      "lane. To import it as that translation, switch to that language lane in the editor, then " +
      "start again from Import.",
    "importExport.intent.translation.noFilesLead": "A project lead needs to add a source text first. A translation goes into a file that's already here.",
    // AQU-2304: the same sentence for an org that has reserved source imports
    // for maintainers. "A project lead needs to…" would tell a project lead to
    // do the thing their org has just stopped them doing.
    "importExport.intent.translation.noFilesMaintainer": "A maintainer needs to add a source text first. A translation goes into a file that's already here.",
    "importExport.intent.translation.laneArchived":
      "{lane} has been archived and is read-only. Switch to another language lane to import a " +
      "translation.",
    "importExport.translationCheck.manyTitle": "Some of these look like translations",
    "importExport.translationCheck.manyBody": plural({
      one: "{count} of these files may be a translation of a file already in this project: {files}. To bring in a translation, choose \"A translation\" and add one file at a time.",
      other: "{count} of these files may be translations of files already in this project: {files}. To bring in a translation, choose \"A translation\" and add one file at a time.",
    }),
    // AQU-1365 (PR 3 pass): the check's answers as option cards, each a short
    // title and one line saying what choosing it does.
    "importExport.translationCheck.whatIsIt": "What is it?",
    "importExport.translationCheck.option.translation.title": "A translation of {book}",
    "importExport.translationCheck.option.translation.description": "Fills {book}'s empty translation lines. You check every match before anything is saved.",
    "importExport.translationCheck.option.update.title": "A new version of {book}'s source text",
    "importExport.translationCheck.option.update.description": "Updates {book}'s source lines from this file. Translations, comments and audio are kept.",
    "importExport.translationCheck.option.separate.title": "A separate source text",
    "importExport.translationCheck.option.newSource.title": "New source text",
    "importExport.translationCheck.option.addAsSource.description": "Adds it to the project as new source text. Nothing already here changes.",
    "importExport.translationCheck.option.chooseFile.title": "A translation",
    "importExport.translationCheck.option.chooseFile.description": "Choose the file it translates, then check every match before anything is saved.",
    "importExport.translationCheck.option.leaveOut.title": plural({
      one: "Leave it out",
      other: "Leave those out",
    }),
    "importExport.translationCheck.option.leaveOut.description": plural({
      one: "Imports only {count} other file, as new source text.",
      other: "Imports only {count} other files, as new source text.",
    }),
    "importExport.translationCheck.option.importAll.title": "Import them all",
    "importExport.translationCheck.option.importAll.description": "Adds every file to the project as new source text, those included.",
    "importExport.review.useOtherFile": "Import into {fileName} instead",
    // AQU-2426: importing and splitting recordings.
    "importExport.recordingChoice.title": "Import {name}",
    "importExport.recordingChoice.titleMany": plural({ one: "Import {count} recording", other: "Import {count} recordings" }),
    "importExport.recordingChoice.description": "No subtitle file came with this recording. Bring it in whole, or transcribe it to find its lines.",
    "importExport.recordingChoice.descriptionMany": plural({ one: "None of them came with a subtitle file. Choose once for all {count}.", other: "None of them came with a subtitle file. Choose once for all {count}." }),
    "importExport.recordingChoice.wholeNote": "Whole, it comes in as one line, and you can split it into lines later from its ⋯ menu.",
    "importExport.recordingChoice.wholeNoteMany": "Whole, each comes in as one line, and you can split them into lines later from their ⋯ menu.",
    "importExport.recordingChoice.captionsNotRead": "{name} is over {maxSize}, so it was not checked for captions inside it. If it has any, import them as a subtitle file along with it.",
    "importExport.recordingChoice.captionsNotReadMany": plural({
      one: "{count} of these is over {maxSize}, so it was not checked for captions inside it. If it has any, import them as a subtitle file along with it.",
      other: "{count} of these are over {maxSize}, so they were not checked for captions inside them. If they have any, import them as subtitle files along with them.",
    }),
    "importExport.recordingChoice.inAll": "In all",
    "importExport.recordingChoice.list": "Recordings to import",
    "importExport.recordingChoice.import": "Import",
    "importExport.recordingChoice.importTranscribe": "Import and transcribe…",
    "importExport.recordingChoice.whyNot": "Why you can't transcribe here",
    "importExport.recordingChoice.costTitle": "Import and transcribe {name}",
    "importExport.recordingChoice.costTitleMany": plural({ one: "Import and transcribe {count} recording", other: "Import and transcribe {count} recordings" }),
    "importExport.recordingChoice.transcribeAndImport": "Transcribe and import",
    "importExport.recordingChoice.findsLines": "It finds the lines from the words, at sentence ends and real pauses, and fills in each line's text.",
    "importExport.recordingChoice.later": "You can import the recording whole now and transcribe it later.",
    // COMEANDSEE slice 2 (board 78): a dubbing episode's files dropped together.
    // AQU-3025
    "importExport.dialog.audioCharacterModeLabel": "By character",
    "importExport.dialog.audioLineModeLabel": "By line",
    "importExport.dialog.subtitleTargetSubtitleLabel": "Subtitle {format}",
    "importExport.dialog.subtitleTargetSubtitleHint": "The translated lines, timed to the film — the file this project produces.",
    "importExport.dialog.subtitleTargetAudioLabel": "Audio {format}",
    "importExport.dialog.subtitleTargetAudioHint": "The audio cues, in their own timings — what was actually said, for checking the recordings against the picture.",
    "importExport.status.audioNoEncoder": "This browser can't encode audio itself, so it can't make M4A files. Choose MP3 or WAV.",
    "importExport.status.audioNoAacEncoder": "This browser has no AAC encoder, so it can't make M4A files. Choose MP3 or WAV.",
    "importExport.status.audioNoWebAssembly": "This browser has WebAssembly switched off (Lockdown Mode does this), so it can't make MP3 files. Choose WAV.",
    "importExport.status.audioWebAssemblyBlocked": "This copy of the app doesn't let the MP3 encoder run, so MP3 can't be made here. Choose WAV, or update the app.",
    "importExport.status.audioEncoderUnavailable": "MP3 needs a file this app couldn't load. Check your connection and try again.",
    "importExport.localFolder.linkedToast": "Linked folder \"{name}\"",
    "importExport.localFolder.linkFailed": "Could not link folder",
    "importExport.localFolder.syncErrors": "Sync finished with errors: {reason}",
    "importExport.localFolder.syncUpToDate": "Folder is up to date",
    "importExport.localFolder.synced": "Folder synced ({changes})",
    "importExport.localFolder.syncedImported": plural({ one: "{count} imported", other: "{count} imported" }, "count"),
    "importExport.localFolder.syncedRevised": plural({ one: "{count} revised", other: "{count} revised" }, "count"),
    "importExport.localFolder.syncedExported": plural({ one: "{count} exported", other: "{count} exported" }, "count"),
    "importExport.localFolder.invalidTemplate": "Invalid output path template: {reason}",
    "importExport.localFolder.templateEmpty": "Output path template cannot be empty.",
    "importExport.localFolder.templateInvalidCharacter": "Output path template contains an invalid character.",
    "importExport.localFolder.templateAbsolute": "Output path must be relative to the linked folder.",
    "importExport.localFolder.templateEscapes": "Output path cannot escape the linked folder using '..'.",
    "importExport.localFolder.templateForbiddenCharacter": "Output path contains characters not allowed in filenames.",
    "importExport.localFolder.templateNeedsSubfolder": "Include a subfolder (e.g. translations/...) or {langToken} so exports never overwrite source files.",
    "importExport.localFolder.templateOverwritesSource": "This path would overwrite the source file {path}. Use a different subfolder or add {langToken}.",
  },
  context: {
    _context: {
      description:
        'Importing a source document into a project and exporting a translation back out — the format pickers, per-format hints, upload progress, collision handling and failure messages. Importing is the very first action a translator takes in Aquilla, so these strings are read before any other working surface.',
    },
    keys: {
      // Drive folder sync (AQU-2459): a card under the Google Drive import that
      // links a Drive folder the server checks every few seconds.
      "importExport.driveFolderSync.description": {
        description:
          "Explains how to link a Google Drive folder so Aquilla keeps its documents in sync: share the folder with an address, paste the folder's link. Edits in Drive update the source text; translations stay where they are.",
        placeholders: {
          email: "The Google service-account email address the folder must be shared with, e.g. aquilla-sync@example.iam.gserviceaccount.com. Keep it exactly as given.",
        },
      },
      "importExport.driveFolderSync.linkSummary": {
        description:
          "One line under a linked Drive folder's name: how many of its files are in the project, who linked it, and when Aquilla last checked it. Count-governed.",
        placeholders: {
          count: "Number of files from the folder that are in the project; also governs the plural form.",
          user: "Username of the person who linked the folder.",
          when: "Local clock time of the last check, e.g. 3:42:10 PM, or a dash when it has not run yet.",
        },
      },
      "importExport.driveFolderSync.passResult": {
        description: "Status line after the person presses Sync now on a linked Drive folder: what that check did.",
        placeholders: {
          created: "Number of new files added to the project from the folder.",
          revised: "Number of existing files whose source text was updated.",
        },
      },

      // Import preview notices for subtitle files (AQU-2119) — shown in the
      // PreviewPanel's "Review before importing" list before anything is
      // written, so a .vtt whose cue times leave out the hours is reported
      // instead of quietly losing those cues.
      "importExport.notices.subtitleShortFormTimestamps": {
        description:
          "Preview notice after importing a subtitle file whose cue times used WebVTT's short form (no hours). Aquilla read them as minutes and seconds and kept the cues; the notice exists because those cues used to disappear. Count-governed. '01:03.209' is a literal example of such a time — keep it as written.",
        placeholders: {
          count:
            "Number of cue timestamps that were read as minutes and seconds; also governs the plural form.",
        },
      },
      "importExport.notices.subtitleCuesUnreadable": {
        description:
          "Preview notice after importing a subtitle file in which some cue timestamp lines still could not be read, so those cues' words are not being imported. A loss the person needs to see before committing the import. Count-governed.",
        placeholders: {
          count:
            "Number of cue timestamp lines that produced no cue; also governs the plural form.",
        },
      },
      "importExport.notices.pdfImageOnlyPages": {
        description:
          "Preview notice after importing a PDF in which some pages are scanned images with no text. Their text pages are imported; these pages are not. Count-governed.",
        placeholders: {
          pages: "The page numbers, comma-separated (\"2, 5, 9\") — not translated.",
        },
      },

      // Frames written as hundredths (AQU-2197) — the import preview's warning
      // for a subtitle file converted from video timecode without its frame
      // rate, and the choice to fix it or keep it. The rate the fix uses is
      // worked out and stated, never asked for.
      "importExport.framesAsHundredths.warning": {
        description:
          "Warning at the top of the import preview for a subtitle file whose every cue time looks like a video frame number written as hundredths of a second (00:01:06:15 written as 00:01:06.150). Says the consequence plainly: lines start early, by up to 0.7 seconds.",
      },
      "importExport.framesAsHundredths.infoLabel": {
        description:
          "Accessible name of the small (i) button beside that warning, which shows the longer explanation.",
      },
      "importExport.framesAsHundredths.explain": {
        description:
          "The longer explanation behind the (i): what timecode is, how a converter that forgets the frame rate turns a frame number into hundredths of a second, the pattern that gives this file away, and how the fix picks its frame rate (the linked film's when it fits, otherwise the one the highest frame number implies). The times (00:01:06:15, 00:01:06.150, 00:01:06.625) are literal examples; keep them as written.",
        placeholders: {
          max: "The highest frame number seen, as one or two digits; shown after a decimal point with a trailing 0 (for 23 the text reads '.230').",
        },
      },
      "importExport.framesAsHundredths.fix": {
        description:
          "The first choice, selected to start with: convert the file's times back from frame numbers into real times.",
      },
      "importExport.framesAsHundredths.fixFilm": {
        description:
          "Line under 'Fix the times' when the rate comes from the video linked to the file, which states its own frame rate.",
        placeholders: { rate: "A frame rate as written in film work: 23.976, 24, 25, 29.97 or 30." },
      },
      "importExport.framesAsHundredths.fixFrames": {
        description:
          "Line under 'Fix the times' when there is no linked video (or its rate does not fit), so the rate is the one the file's highest frame number points to: a file that never goes past frame 23 is read at 23.976, the usual rate for TV and streaming.",
        placeholders: { rate: "A frame rate as written in film work: 23.976, 24, 25, 29.97 or 30." },
      },
      "importExport.framesAsHundredths.fixChosen": {
        description: "Line under 'Fix the times' once the person has picked a frame rate themselves.",
        placeholders: { rate: "A frame rate as written in film work: 23.976, 24, 25, 29.97 or 30." },
      },
      "importExport.framesAsHundredths.fixPending": {
        description:
          "Line under 'Fix the times' for the moment the linked video's frame rate is being read over the network.",
      },
      "importExport.framesAsHundredths.otherRate": {
        description:
          "Quiet link after that line. Clicking it shows a frame-rate picker, for someone who knows the file's rate is different.",
      },
      "importExport.framesAsHundredths.rateLabel": {
        description: "Accessible name of the frame-rate picker (23.976, 24, 25, 29.97 or 30).",
      },
      "importExport.framesAsHundredths.keep": {
        description: "The second choice: import the file's times unchanged.",
      },

      // Timeline media import (AQU-1431) — the three dialogs that review segments
      // against a media file before anything is saved: the shared media import
      // preview, Attach captions, and Align script. In all of them {number} is a
      // segment's 1-based position in the list on screen, not a stored id, so it
      // renumbers as the reviewer removes rows.
      "importExport.mediaPreview.embedded": {
        description:
          "Choice in the text-source picker of the media import preview, naming a subtitle track found inside the uploaded MP4/M4A when that track declares no language of its own.",
        placeholders: {
          number: "1-based position of this embedded caption track within the media file.",
        },
      },
      "importExport.mediaPreview.embeddedLanguage": {
        description:
          "The same embedded-subtitle-track choice as mediaPreview.embedded, used when the track does declare a language. Keep the language in parentheses after the track name so the two variants line up in the picker.",
        placeholders: {
          number: "1-based position of this embedded caption track within the media file.",
          language:
            "Language tag the track declares ('en', 'spa') — literal data read from the file, not translated.",
        },
      },
      "importExport.mediaPreview.title": {
        description:
          "Default heading of the media import preview dialog, naming the media file whose segments are being reviewed. A calling dialog may replace this heading with its own (Attach captions and Align script both do).",
        placeholders: {
          name: "Filename of the media being imported — literal data, not translated.",
        },
      },
      "importExport.mediaPreview.captionCount": {
        description:
          "Start of the live summary line above the caption list in the media import preview: how many captions the selected text source holds. Count-governed. The time span the captions cover follows after ' · ' as plain numbers, and when some captions are invalid mediaPreview.needsAttention follows after another ' · '.",
        placeholders: {
          count:
            "Number of captions in the selected text source; also governs the plural form.",
        },
      },
      "importExport.mediaPreview.needsAttention": {
        description:
          "Last clause of that same summary line, appended after ' · ' when some captions have missing wording or timings outside the media. Count-governed, and a fragment rather than a sentence — it continues the line mediaPreview.captionCount starts, so the captions are understood.",
        placeholders: {
          count:
            "Number of captions that currently fail validation; also governs the plural form.",
        },
      },
      "importExport.mediaPreview.listLabel": {
        description:
          "Accessible name of the list of captions in the media import preview, announced by a screen reader when it enters the list. Not shown on screen.",
      },
      "importExport.mediaPreview.noWording": {
        description:
          "Shown in place of the wording on a caption line that has no text, in muted italics. A short state, not an instruction.",
        maxLength: 24,
      },
      "importExport.mediaPreview.edit": {
        description:
          "Accessible name of the small pencil button on one caption line in the media import preview; it opens that line's wording and times for editing in place. Names the caption because one sits on every line.",
        placeholders: { number: "1-based position of the caption in the list on screen." },
      },
      "importExport.mediaPreview.wording": {
        description:
          "Accessible name of the text box holding one caption's wording while that line is open for editing in the media import preview.",
        placeholders: { number: "1-based position of the caption in the list on screen." },
      },
      "importExport.mediaPreview.start": {
        description:
          "Accessible name of the field for one caption's start time while that line is open for editing. The field takes a time as the list shows it (1:02.5) or plain seconds.",
        placeholders: { number: "1-based position of the caption in the list on screen." },
      },
      "importExport.mediaPreview.end": {
        description:
          "Accessible name of the field for one caption's end time while that line is open for editing, as mediaPreview.start.",
        placeholders: { number: "1-based position of the caption in the list on screen." },
      },
      "importExport.mediaPreview.remove": {
        description:
          "Accessible name of the small X button that drops one caption from the import in the media import preview. Names the caption because one sits on every line.",
        placeholders: { number: "1-based position of the caption in the list on screen." },
      },
      "importExport.mediaPreview.confidence": {
        description:
          "Badge on a segment produced by automatic alignment, reporting how well its timings matched. The literal '%' sign follows the placeholder in the string; {percent} is the number alone.",
        placeholders: {
          percent: "Alignment confidence as a whole number 0–100, without the percent sign.",
        },
      },
      "importExport.captionTrack.title": {
        description:
          "Heading of the Attach captions dialog, naming the media file the caption track will be attached to.",
        placeholders: {
          name: "Filename of the media the captions attach to — literal data, not translated.",
        },
      },
      "importExport.captionTrack.rowsDescription": {
        description:
          "Subtitle of the Attach captions dialog when the file is a linked video " +
          "with no rows yet: the chosen caption file's timed lines become the " +
          "file's own rows instead of a timeline track. The review screen that " +
          "follows lets the person correct wording and timing.",
      },
      "importExport.captionTrack.addAsRows": {
        description:
          "Confirm button of that dialog in the same case.",
        maxLength: 32,
      },
      "importExport.captionTrack.rowsExist": {
        description:
          "Error in that dialog (and in the Use-as-rows confirmation) when someone " +
          "else gave the file rows meanwhile, so these captions cannot become its " +
          "rows. The editor has already loaded those rows behind the dialog.",
      },
      "importExport.captionTrack.rowsFailed": {
        description:
          "Error in the same dialog when adding the captions as rows failed for any " +
          "other reason (the connection, or the file changed). Pressing the button " +
          "again retries without adding anything twice.",
      },
      "importExport.captionReference.menu": {
        description:
          "Item in the open file's ⋯ menu: choose a caption file (VTT, SRT or SBV); it is imported as its own " +
          "file in the project and linked to the open file as a reference (shown read-only beside its lines). " +
          "The ellipsis means a dialog follows.",
        maxLength: 40,
      },
      "importExport.captionReference.title": {
        description:
          "Heading of the dialog opened by that menu item, naming the open file the captions will be linked to.",
        placeholders: {
          name: "The open file's name — literal data, not translated.",
        },
      },
      "importExport.captionReference.description": {
        description:
          "Subtitle of that dialog: what happens to the chosen caption file.",
        placeholders: {
          name: "The open file's name — literal data, not translated.",
        },
      },
      "importExport.captionReference.add": {
        description:
          "Confirm button at the end of that dialog's review of the captions' wording and timing.",
        maxLength: 32,
      },
      "importExport.captionReference.failed": {
        description:
          "Error in that dialog when the caption file could not be imported. The reviewed captions stay in the " +
          "dialog so the person can press the button again.",
      },
      "importExport.scriptAlignment.title": {
        description:
          "Heading of the Align script dialog, naming the media file the pasted or uploaded script is being aligned to.",
        placeholders: {
          name: "Filename of the media the script aligns to — literal data, not translated.",
        },
      },
      "importExport.scriptAlignment.overwrite": {
        description:
          "Label on the destination field of the Align script dialog, warning how much of the chosen track the aligned segments would replace.",
        placeholders: {
          count: "Number of segments already in the destination track.",
        },
      },
      "importExport.scriptAlignment.wording": {
        description:
          "Label of the textarea holding one aligned segment's text in the Align script dialog. Short field label, not an instruction.",
        placeholders: { number: "1-based position of the segment in the list on screen." },
      },
      "importExport.scriptAlignment.start": {
        description:
          "Label of the number input for one aligned segment's start time in the Align script dialog. The unit is decimal seconds, not a timecode.",
        placeholders: { number: "1-based position of the segment in the list on screen." },
      },
      "importExport.scriptAlignment.end": {
        description:
          "Label of the number input for one aligned segment's end time in the Align script dialog. As with scriptAlignment.start, the unit is decimal seconds.",
        placeholders: { number: "1-based position of the segment in the list on screen." },
      },
      "importExport.scriptAlignment.coverage": {
        description:
          "Badge on an aligned segment reporting how much of its wording the aligner matched to the audio on its first pass. The literal '%' sign follows the placeholder in the string; {percent} is the number alone.",
        placeholders: {
          percent: "Initial word-match score as a whole number 0–100, without the percent sign.",
        },
      },
      "importExport.scriptAlignment.review": {
        description:
          "Label of the checkbox a reviewer ticks to confirm a low-confidence aligned segment, which is what releases the dialog's Use button. First person on purpose — the reviewer is attesting, not being instructed.",
        placeholders: { number: "1-based position of the segment in the list on screen." },
      },
      "importExport.scriptAlignment.listen": {
        description:
          "Button that plays back just one segment's span of the media from the Align script dialog, so the reviewer can hear what the timings cover.",
        placeholders: { number: "1-based position of the segment in the list on screen." },
      },
      "importExport.result.reportImportedCount": {
        description:
          "Plain-text clipboard report: how many items imported successfully, interpolated into reportHeader.",
        placeholders: { count: "Number of items successfully imported." },
      },
      "importExport.result.reportSkippedCount": {
        description:
          "Plain-text clipboard report: how many items were skipped, interpolated into reportHeader.",
        placeholders: { count: "Number of items skipped during import." },
      },
      "importExport.result.reportHeader": {
        description:
          "First line of the plain-text import report copied to the clipboard. {imported} and {skipped} are the already-pluralized phrases from reportImportedCount/reportSkippedCount — do not re-translate the numbers inside them, just place the two phrases in the sentence.",
        placeholders: {
          imported: "Pre-rendered '<n> item(s) imported' phrase.",
          skipped: "Pre-rendered '<n> item(s) skipped' phrase.",
        },
      },
      "importExport.result.summaryImported": {
        description:
          "On-screen result summary, first clause: how many items imported. {count} is rendered as a bold styled number by the caller (RichMessage) — the string still needs the plural form for the surrounding words. Ends with a semicolon because it is immediately followed by summarySkipped in the same sentence.",
        placeholders: { count: "Bold-styled count of successfully imported items." },
      },
      "importExport.result.summarySkipped": {
        description:
          "On-screen result summary, second clause, immediately after summaryImported in the same sentence. {count} is rendered as a bold styled number by the caller (RichMessage).",
        placeholders: { count: "Bold-styled count of items that could not be imported." },
      },
      "importExport.direction.changeLaterHint": {
        description:
          "Hint below the source/target language fields on the post-import direction prompt. {path} is a bold-styled literal breadcrumb naming where to change this later, rendered by RichMessage.",
        placeholders: { path: "Bold-styled settings breadcrumb ('Project Settings → Project Info')." },
      },
      "importExport.macula.description": {
        description:
          "Intro paragraph on the Macula Hebrew/Greek import panel, explaining what a Macula TSV file is and where to get one. {link} is a hyperlink to the Macula GitHub repo, rendered by RichMessage.",
        placeholders: { link: "Hyperlink reading 'Clear Bible's Macula project'." },
      },
      "importExport.macula.uploadingCells": {
        description: "Upload progress line on the Macula panel: how many cells have been enqueued so far.",
        placeholders: {
          enqueued: "Number of cells enqueued so far, already locale-formatted.",
          total: "Total cell count; also governs the plural form.",
        },
      },
      "importExport.tn.description": {
        description:
          "Intro paragraph on the Translation Notes import panel. {link} is a hyperlink to the unfoldingWord TN catalog entry, rendered by RichMessage.",
        placeholders: { link: "Hyperlink reading 'unfoldingWord-style Translation Notes'." },
      },
      "importExport.tn.uploadingNotes": {
        description: "Upload progress line on the Translation Notes and Biblica panels: how many note cells have been enqueued.",
        placeholders: {
          enqueued: "Number of note cells enqueued so far, already locale-formatted.",
          total: "Total note count; also governs the plural form.",
        },
      },
      "importExport.tn.rowsSkipped": {
        description:
          "Warning shown on the Translation Notes panel when some TSV rows lacked a canonical reference and were skipped.",
        placeholders: { count: "Number of skipped rows." },
      },
      "importExport.obs.description": {
        description:
          "Intro paragraph on the Open Bible Stories import panel. {link} is a hyperlink to the unfoldingWord/door43 OBS repo, rendered by RichMessage.",
        placeholders: { link: "Hyperlink reading 'unfoldingWord/door43'." },
      },
      "importExport.obs.downloading": {
        description:
          "Download-phase progress line on the OBS panel. {progress} is a pre-formatted byte-transfer string (e.g. '12.4 / 40.0 MB (31%)') from the shared byte-progress formatter — do not re-format the number inside it.",
        placeholders: { progress: "Pre-formatted byte transfer progress string." },
      },
      "importExport.obs.uploadingFrames": {
        description: "Upload-phase progress line on the OBS panel: how many story frames have been enqueued.",
        placeholders: {
          enqueued: "Number of frames enqueued so far, already locale-formatted.",
          total: "Total frame count, already locale-formatted.",
        },
      },
      "importExport.sdbh.description": {
        description:
          "Intro paragraph on the SDBH Hebrew lexicon import panel. {dictName} is the bold-styled dictionary name, {masterFile} and {localizedFile} are monospaced example filenames — all three rendered by RichMessage, and the filenames are literal data, not translated.",
        placeholders: {
          dictName: "Bold-styled dictionary name ('Semantic Dictionary of Biblical Hebrew').",
          masterFile: "Monospaced example master filename ('SDBH-en.JSON') — not translated.",
          localizedFile: "Monospaced example localized filename ('SDBH-es.JSON') — not translated.",
        },
      },
      "importExport.sdbh.fileProgress": {
        description: "Fragment appended to the SDBH upload phase label naming which multi-file step is in progress.",
        placeholders: { index: "1-based index of the file currently processing.", count: "Total file count for this phase." },
      },
      "importExport.sdbh.cellsProgress": {
        description: "Fragment appended to the SDBH upload phase label showing cell upload progress.",
        placeholders: {
          enqueued: "Number of cells enqueued so far, already locale-formatted.",
          total: "Total cell count, already locale-formatted.",
        },
      },
      "importExport.sdbh.notImported.body": {
        description:
          "Warning shown on the SDBH panel before upload when some contextual meanings have verse-reference lists too long to store in cell metadata. The user can cancel or proceed.",
        placeholders: {
          count: "Number of affected contextual meanings.",
          max: "The reference-count threshold above which a list is not imported, already locale-formatted.",
        },
      },
      "importExport.sdbh.notImported.item": {
        description: "One row in the list of affected contextual meanings under the not-imported warning.",
        placeholders: {
          lemma: "Hebrew headword of the affected entry — literal data, not translated.",
          count: "How many verse references that meaning lists, already locale-formatted.",
        },
      },
      "importExport.sdbh.notImported.more": {
        description: "Trailing row when the affected-meanings list is truncated to its first few entries.",
        placeholders: { count: "Number of additional affected meanings not listed." },
      },
      "importExport.biblica.splitSentencesLabel": {
        description:
          "Visible label AND the checkbox's own accessible name (identical text, reused directly rather than duplicated as a separate aria-label key) for splitting long Biblica study notes into one cell per sentence.",
      },
      "importExport.biblica.treasureHuntLabel": {
        description:
          "Visible label AND the checkbox's own accessible name (identical text, reused directly) for switching the Biblica importer to the Treasure Hunt Bible InDesign template. 'Treasure Hunt Bible' is a product title — keep it recognizable.",
      },
      "importExport.biblica.reach4lifeLabel": {
        description:
          "Visible label AND the checkbox's own accessible name (identical text, reused directly) for switching the Biblica importer to the Reach 4 Life InDesign template. 'Reach 4 Life' is a product title — keep it recognizable.",
      },
      "importExport.biblica.eblLabel": {
        description:
          "Visible label AND the checkbox's own accessible name (identical text, reused directly) for switching the Biblica importer to the Equipping Biblical Leaders InDesign template. 'EBL' is the programme's own abbreviation of 'Equipping Biblical Leaders' and is how Biblica names these files — keep the abbreviation rather than expanding or translating it. Note the article agrees with the abbreviation, not the expansion.",
      },
      "importExport.biblica.editionQuestion": {
        description:
          "Caption above the three mutually exclusive Biblica title checkboxes (Treasure Hunt Bible, Reach 4 Life, EBL). It also names the group for screen readers, so it must read as a question about the file being imported, not as a command.",
      },
      "importExport.biblica.editionQuestionHint": {
        description:
          "Hint under that caption. Explains why the person importing has to answer — the package does not identify its own title — that at most one box applies, and that leaving all three clear reads the file as a Biblica Study Bible notes package (the importer's default).",
      },
      "importExport.biblica.readingPackageWithProgress": {
        description: "Parse-phase progress line on the Biblica panel while unpacking the IDML package, once a file count is known.",
        placeholders: {
          completed: "Number of internal IDML parts processed so far.",
          total: "Total number of internal IDML parts.",
        },
      },
      "importExport.biblica.paragraphsSkipped": {
        description: "Notice on the Biblica panel: how many scripture (non-note) paragraphs were intentionally skipped.",
        placeholders: { count: "Number of scripture paragraphs skipped, already locale-formatted." },
      },
      "importExport.bibleSwap.modeGroupAriaLabel": {
        description:
          "Accessible name for the Bible Swap replacement-mode radio group on the Export dialog, offering notes-only, Surgical, or Structure replacement.",
      },
      "importExport.bibleSwap.languageAriaLabel": {
        description:
          "Accessible name for the select that chooses which language's versification mapping the Bible Swap uses.",
      },
      "importExport.bibleSwap.analyzingPercent": {
        description:
          "Percentage shown beside the spinner in the Bible Swap compatibility card while the chosen Bible file is being scored.",
        placeholders: { percent: "Analysis progress from 0 to 100, already locale-formatted." },
      },
      "importExport.bibleSwap.analyzeFailed": {
        description:
          "Error line replacing the Bible Swap compatibility report when the chosen Bible IDML could not be analysed. The reason is an untranslated technical message from the analyser.",
        placeholders: { reason: "Untranslated technical failure message from the analyser." },
      },
      "importExport.bibleSwap.booksMatched": {
        description:
          "Bible Swap compatibility report row: how many books of the Biblica file were found in the chosen Bible file.",
        placeholders: {
          found: "Number of books found in the Bible file, already locale-formatted.",
          expected: "Number of books the Biblica file contains, already locale-formatted.",
        },
      },
      "importExport.bibleSwap.chaptersMatched": {
        description: "Bible Swap compatibility report row: chapter coverage of the chosen Bible file.",
        placeholders: {
          found: "Number of chapters found in the Bible file, already locale-formatted.",
          expected: "Number of chapters the Biblica file contains, already locale-formatted.",
        },
      },
      "importExport.bibleSwap.versesMatched": {
        description: "Bible Swap compatibility report row: verse coverage of the chosen Bible file.",
        placeholders: {
          found: "Number of verses found in the Bible file, already locale-formatted.",
          expected: "Number of verses the Biblica file contains, already locale-formatted.",
        },
      },
      "importExport.bibleSwap.projectedMatch": {
        description:
          "Headline of the Bible Swap compatibility report: the share of verses the chosen Bible file is expected to replace. The literal % sign follows the placeholder in the English string.",
        placeholders: { percent: "Projected match as a whole number, already locale-formatted." },
      },
      "importExport.bibleSwap.planSummary": {
        description:
          "Bible Swap compatibility report line describing the versification plan: verses mapped straight across, dropped because the Bible file lacks them, or inserted because the Bible file splits them.",
        placeholders: {
          mapped: "Count of verses mapped one-to-one, already locale-formatted.",
          removed: "Count of verses with no counterpart in the Bible file, already locale-formatted.",
          inserted: "Count of verses the Bible file adds, already locale-formatted.",
        },
      },
      "importExport.bibleSwap.bookMismatch": {
        description:
          "One row of the Bible Swap 'Largest mismatches' list, naming a book and how far its verse count diverges.",
        placeholders: {
          book: "Book code as it appears in the IDML (e.g. 'GEN') — not translated.",
          missing: "Verses the Biblica file has that the Bible file lacks, already locale-formatted.",
          extra: "Verses the Bible file has that the Biblica file lacks, already locale-formatted.",
        },
      },
      "importExport.bibleSwap.status.done": {
        description:
          "Success line after an export that included a Bible Swap, reporting the downloaded file and how much verse text was replaced.",
        placeholders: {
          fileName: "Name of the downloaded IDML file — not translated.",
          count: "Number of verses whose text was replaced, already locale-formatted.",
          stories: "Number of IDML story files touched, already locale-formatted.",
        },
      },
      "importExport.bibleSwap.status.failed": {
        description:
          "Shown when the Bible Swap step failed but the notes-only export still succeeded and downloaded. The reason is an untranslated technical message.",
        placeholders: { reason: "Untranslated technical failure message from the swap engine." },
      },
      "importExport.dcs.importingResource": {
        description:
          "In-progress heading on the Door43 (DCS) panel while a resource is being imported. {ref} is a literal ' @ <release>' suffix or empty string, not independently translated.",
        placeholders: {
          resource: "Full name of the Door43 resource being imported, or a generic fallback noun.",
          ref: "Literal ' @ <release tag>' suffix, or empty string when no release is pinned.",
        },
      },
      "importExport.dcs.filesProgress": {
        description: "Upload progress line on the Door43 (DCS) panel while importing.",
        placeholders: {
          uploaded: "Number of files uploaded so far, already locale-formatted.",
          total: "Total file count, already locale-formatted.",
        },
      },
      "importExport.dcs.pinnedToRelease": {
        description:
          "Confirmation on the Door43 (DCS) import-complete screen that the project was pinned to a release. {ref} is a bold-styled release tag, rendered by RichMessage.",
        placeholders: { ref: "Bold-styled release tag the project was pinned to." },
      },
      "importExport.landing.noMatches": {
        description: "Shown on the import landing screen when the specialized-importer filter matches nothing.",
        placeholders: { filter: "The user's current filter text, echoed back verbatim." },
      },
      "importExport.landing.filterAriaLabel": {
        description: "Accessible name for the specialized-importer filter search field on the import landing screen.",
      },
      "importExport.landing.comingSoonTooltip": {
        description:
          "Tooltip on a disabled (not-yet-available) import format card on the landing screen. {title} is that format's own translated title.",
        placeholders: { title: "The disabled option's translated title." },
      },
      "importExport.collision.intro": {
        description: "Heading of the re-import collision panel, above the per-file resolution list.",
        placeholders: { count: "Number of colliding files detected." },
      },
      "importExport.collision.existing": {
        description: "Names the existing file a detected collision matches, inside one collision row.",
        placeholders: { name: "Name of the existing file in the project." },
      },
      "importExport.helloao.description": {
        description:
          "Intro paragraph on the Bible API (helloao.org) translation picker. {link} is a hyperlink to the API docs, rendered by RichMessage.",
        placeholders: { link: "Hyperlink reading 'Free Use Bible API'." },
      },
      "importExport.helloao.failedToLoadList": {
        description: "Error shown when the helloao.org translations list fails to load.",
        placeholders: { error: "Raw error message." },
      },
      "importExport.helloao.languageAndBookCount": {
        description: "Second line of a translation row in the helloao.org picker list: language name and book count.",
        placeholders: {
          language: "The translation's language name, as supplied by the API — not translated.",
          count: "Number of books the translation contains.",
        },
      },
      "importExport.helloao.failedToLoadBooks": {
        description: "Error shown when the book list for a chosen helloao.org translation fails to load.",
        placeholders: { error: "Raw error message." },
      },
      "importExport.helloao.booksSelected": {
        description: "Selection counter above the book checklist on the helloao.org book-selection step.",
        placeholders: { checked: "Number of books currently checked.", total: "Total number of books available." },
      },
      "importExport.helloao.uploadingVerses": {
        description: "Upload-phase progress line on the helloao.org book-selection step.",
        placeholders: {
          enqueued: "Number of verse cells enqueued so far, already locale-formatted.",
          total: "Total verse cell count, already locale-formatted.",
        },
      },
      "importExport.helloao.searchAriaLabel": {
        description: "Accessible name for the translation search field on the helloao.org picker step.",
      },
      "importExport.helloao.presetAriaLabel": {
        description: "Accessible name for the Whole bible / Old Testament / New Testament segmented preset control.",
      },
      "importExport.helloao.approxVerseCount": {
        description: "Approximate verse-count badge shown once books are selected on the helloao.org book-selection step.",
        placeholders: { count: "Approximate number of verses across the selected books, already locale-formatted." },
      },
      "importExport.ebible.modeTabsAriaLabel": {
        description: "Accessible name for the New source file / Into target column mode toggle on the eBible panel.",
      },
      "importExport.ebible.searchAriaLabel": {
        description: "Accessible name for the translation search field on the eBible panel.",
      },
      "importExport.ebible.sourceDescription": {
        description:
          "Intro paragraph on the eBible corpus panel, source-file mode. {link} is a hyperlink to the eBible GitHub repo, rendered by RichMessage.",
        placeholders: { link: "Hyperlink reading 'BibleNLP/ebible corpus'." },
      },
      "importExport.ebible.otBooks": {
        description: "Old Testament book count badge on an eBible translation row ('OT' stays an untranslated abbreviation).",
        placeholders: { count: "Number of Old Testament books the translation contains." },
      },
      "importExport.ebible.ntBooks": {
        description: "New Testament book count badge on an eBible translation row ('NT' stays an untranslated abbreviation).",
        placeholders: { count: "Number of New Testament books the translation contains." },
      },
      "importExport.ebible.downloading": {
        description:
          "Download-phase progress line, shared by the eBible panel (source or target mode) and the helloao.org panel. {progress} is a pre-formatted byte-transfer string — do not re-format the number inside it.",
        placeholders: { id: "The translation's short id (e.g. 'KJV' or 'BSB').", progress: "Pre-formatted byte transfer progress string." },
      },
      "importExport.ebible.committingVerses": {
        description: "Progress line while target-mode verse matches are being committed to the project.",
        placeholders: {
          enqueued: "Number of verses committed so far, already locale-formatted.",
          total: "Total verse count to commit, already locale-formatted.",
        },
      },
      "importExport.paratext.bookProgressLabel": {
        description: "Upload-progress label naming the book currently uploading, on the Paratext import-in-progress screen.",
        placeholders: {
          book: "Name of the book currently uploading.",
          done: "1-based position of this book among the ones being uploaded.",
          total: "Total number of books being uploaded.",
        },
      },
      "importExport.paratext.booksProgressLabel": {
        description: "Fallback upload-progress label when no single book is in focus, on the Paratext import-in-progress screen.",
        placeholders: { done: "Number of books uploaded so far.", total: "Total number of books being uploaded." },
      },
      "importExport.paratext.uploadingBook": {
        description: "In-progress heading naming the book currently uploading, on the Paratext import screen.",
        placeholders: { book: "Name of the book currently uploading." },
      },
      "importExport.paratext.fetchingSource": {
        description: "In-progress heading while fetching the chosen source Bible corpus, on the Paratext target-import flow.",
        placeholders: { title: "Title of the source translation being fetched." },
      },
      "importExport.paratext.cellsProgress": {
        description: "Progress detail line on the Paratext import-in-progress screen.",
        placeholders: {
          count: "Number of cells uploaded so far, already locale-formatted.",
          total: "Total cell count, already locale-formatted.",
          bookLabel: "Pre-rendered book-progress label (bookProgressLabel or booksProgressLabel).",
        },
      },
      "importExport.paratext.projectDetected": {
        description: "Heading on the Paratext preview screen, above the book checklist.",
        placeholders: { count: "Number of books detected in the Paratext project." },
      },
      "importExport.paratext.languageLabel": {
        description: "Language name prefix in the Paratext preview screen's parse summary line.",
        placeholders: { language: "The detected project language, as written in the Paratext project settings — not translated." },
      },
      "importExport.paratext.cellsParsedHint": {
        description: "Parse-summary line on the Paratext preview screen, after the optional languageLabel prefix.",
        placeholders: { count: "Number of cells parsed, already locale-formatted." },
      },
      "importExport.paratext.includeBookAriaLabel": {
        description: "Accessible name for the per-book include/exclude checkbox on the Paratext preview screen.",
        placeholders: { book: "Display name of the book this checkbox controls." },
      },
      "importExport.paratext.showParsedCellsAriaLabel": {
        description: "Accessible name for the per-book expand-to-preview-cells toggle on the Paratext preview screen.",
      },
      "importExport.paratext.bookCellsCount": {
        description: "Per-book cell-count badge on the Paratext preview screen.",
        placeholders: { bookId: "Three-letter USFM book id (e.g. 'GEN') — not translated.", count: "Number of cells this book contains, already locale-formatted." },
      },
      "importExport.paratext.searchTranslationsAriaLabel": {
        description: "Accessible name for the source-translation search field on the Paratext target-import source picker.",
      },
      "importExport.paratext.duplicateRefsCount": {
        description: "Warning badge on a Paratext preview book row when the same verse reference appears more than once.",
        placeholders: { count: "Number of duplicate references found in this book." },
      },
      "importExport.paratext.moreCells": {
        description: "Truncation notice below a book's first few previewed cells on the Paratext preview screen.",
        placeholders: { count: "Number of additional cells not shown, already locale-formatted." },
      },
      "importExport.upload.idmlCountSuffix": {
        description:
          "Parenthesized progress fragment appended to idmlPhase when an IDML package has more than one internal part — e.g. ' (2/5)'. Keep the leading space and parentheses.",
        placeholders: { completed: "Number of internal parts processed so far.", total: "Total number of internal parts." },
      },
      "importExport.upload.idmlPhase": {
        description:
          "In-progress phase label while parsing an uploaded IDML package on the main Upload files panel. {action} is one of idmlChecking/idmlOpening/idmlReading, already translated; {count} is the optional idmlCountSuffix fragment or an empty string.",
        placeholders: {
          action: "Pre-translated verb (Checking/Opening/Reading).",
          fileName: "Name of the file being processed — not translated.",
          count: "Optional pre-rendered '(n/m)' progress suffix, or empty string.",
        },
      },
      "importExport.upload.mediaNeedsEveryLanguage": {
        description:
          "Line on the Upload files panel, and its error when an audio or video file is dropped, for a " +
          "Project Lead who may not import media: an imported recording is shared by every language, so it " +
          "needs access to every language of the project, and his does not cover them all. 'Maintainer' is " +
          "the project role name; match the members screen.",
      },
      "importExport.upload.mediaAccessChecking": {
        description:
          "Same place, shown briefly (or while offline) while the app asks the server whether this person " +
          "may import audio or video.",
      },
      "importExport.upload.readingFile": {
        description: "Parse-phase progress label on the Upload files panel for a file whose format is recognized.",
        placeholders: { fileName: "Name of the file being read — not translated." },
      },
      "importExport.upload.analyzingFile": {
        description: "Parse-phase progress label on the Upload files panel for a file needing AI-assisted format detection.",
        placeholders: { fileName: "Name of the file being analyzed — not translated." },
      },
      "importExport.dialog.lineSplitTitle": {
        description: "Title of the question shown before an 'audio by line' export that is too big for this device (an iPad or phone holds about 300 MB at once).",
      },
      "importExport.dialog.lineSplitBody": {
        description: "Body of that question. The export can come out as several zip files, downloaded one after another, each ending at a chapter where the file has chapters; line numbers stay the same in every file.",
        placeholders: {
          size: "Estimated size, such as '640 MB' — the number is already formatted.",
          count: "How many zip files the split export makes; also governs the plural form.",
        },
      },
      "importExport.dialog.lineSplitParts": {
        description: "Button that downloads the export as several smaller zip files.",
        placeholders: { count: "How many zip files; also governs the plural form." },
      },
      "importExport.dialog.lineSplitWhole": {
        description: "Button that exports it as one zip file anyway. Where the browser can, it asks where to save and writes straight to that file.",
      },
      "importExport.status.linePart": {
        description: "Progress while a split 'audio by line' export runs, one zip file after another.",
        placeholders: {
          part: "Which zip file is being made now, from 1.",
          parts: "How many zip files in all.",
          progress: "The progress of this part, already worded (for example 'Collecting 12/80…').",
        },
      },
      "importExport.upload.readingPdfPage": {
        description: "Progress label on the import's Upload files panel while a PDF is read page by page in the browser; on a slow device a long PDF can take minutes.",
        placeholders: {
          fileName: "Name of the PDF being read — not translated.",
          page: "The page being read now, from 1.",
          pages: "How many pages the PDF has.",
        },
      },
      "importExport.pdfReadingPage": {
        description: "Progress line in the rule import dialog and on the Knowledge Base's upload button while a PDF is read page by page in the browser, before its text is used or uploaded.",
        placeholders: {
          page: "The page being read now, from 1.",
          pages: "How many pages the PDF has.",
        },
      },
      "importExport.upload.uploadingFile": {
        description: "Upload-phase progress label on the Upload files panel, naming the file currently uploading.",
        placeholders: { fileName: "Name of the file currently uploading — not translated." },
      },
      "importExport.upload.mediaSent": {
        description: "Under a big recording's or film's upload bar: how much of the file has been sent.",
        placeholders: { sent: "Amount sent, already formatted with its unit (e.g. 512.0 MB).", total: "The file's size, already formatted with its unit." },
      },
      "importExport.upload.mediaRate": {
        description: "Under a big recording's or film's upload bar: how fast it is uploading, per second.",
        placeholders: { rate: "Amount per second, already formatted with its unit (e.g. 0.6 MB)." },
      },
      "importExport.upload.mediaMinutesLeft": {
        description: "Under a big recording's or film's upload bar: roughly how long the upload has left.",
        placeholders: { count: "Whole minutes left." },
      },
      "importExport.upload.aligningIdmlStyles": {
        description:
          "Progress label after an IDML file is updated in place, while existing translations are placed into the source's style runs.",
        placeholders: {
          fileName: "Name of the IDML file whose styles are being aligned — not translated.",
          count: "Number of cells placed so far, already locale-formatted.",
          total: "Number of cells that need placement, already locale-formatted.",
        },
      },
      "importExport.dialog.repairingIdmlCopy": {
        description: "Progress label in the Export dialog while a repaired copy of the current IDML file is being built.",
        placeholders: { fileName: "Display name of the file being copied — not translated." },
      },
      "importExport.dialog.repairIdmlCopyDone": {
        description: "Success message after a repaired IDML copy is created. The original file is not modified.",
        placeholders: { fileName: "Display name of the new repaired copy — not translated." },
      },
      "importExport.dialog.repairIdmlCopyDoneUnmatched": {
        description: "Success message when some translations could not be matched to the re-parsed IDML and remain only on the original file.",
        placeholders: {
          fileName: "Display name of the new repaired copy — not translated.",
          count: "Number of translations that stayed on the original file, already locale-formatted.",
        },
      },
      "importExport.dialog.repairIdmlCopyNeedsOriginal": {
        description: "Error when the file being repaired has no stored IDML package to re-parse.",
      },
      "importExport.dialog.idmlTranslationsNotPlaced": {
        description:
          "Error in the Export dialog when an InDesign (IDML) download stops because translations " +
          "were typed as plain text and are not inside the file's style runs. A 'Place translations' button follows; " +
          "the second sentence says what pressing it costs (the lines lose their validated state).",
        placeholders: { count: "Number of translations that are not in the style runs, already locale-formatted." },
      },
      "importExport.dialog.idmlTranslationsNotPlacedKeep": {
        description:
          "Same error as importExport.dialog.idmlTranslationsNotPlaced, shown to a project lead, " +
          "for whom pressing 'Place translations' keeps each line's validated state.",
        placeholders: { count: "Number of translations that are not in the style runs, already locale-formatted." },
      },
      "importExport.dialog.placedIdmlTranslationsKept": {
        description: "Success message after 'Place translations' when every placed line kept its validated state.",
        placeholders: {
          fileName: "Display name of the IDML file — not translated.",
          count: "Number of translations placed, already locale-formatted.",
        },
      },
      "importExport.dialog.placedIdmlTranslationsMixed": {
        description:
          "Success message after 'Place translations' when validated lines kept their state and the rest " +
          "(lines nobody had validated, or whose words the placement had to change) were saved as drafts.",
        placeholders: {
          fileName: "Display name of the IDML file — not translated.",
          kept: "Number of lines that stay validated, already locale-formatted.",
          drafts: "Number of lines saved as drafts, already locale-formatted.",
        },
      },
      "importExport.dialog.placeIdmlTranslations": {
        description:
          "Button beside that error. Moves each translation's words into the InDesign style runs of its paragraph.",
      },
      "importExport.dialog.placingIdmlTranslations": {
        description: "Progress label in the Export dialog when the 'Place translations' pass starts.",
        placeholders: { fileName: "Display name of the IDML file — not translated." },
      },
      "importExport.dialog.placedIdmlTranslations": {
        description:
          "Success message after 'Place translations' when the placed lines were saved as drafts (none of them kept a validated state).",
        placeholders: {
          fileName: "Display name of the IDML file — not translated.",
          count: "Number of translations placed, already locale-formatted.",
        },
      },
      "importExport.dialog.placedIdmlTranslationsManual": {
        description:
          "Message after 'Place translations' when some lines need the editor's Align styles action before the file can be downloaded.",
        placeholders: {
          fileName: "Display name of the IDML file — not translated.",
          count: "Number of translations left for a manual Align styles pass, already locale-formatted.",
        },
      },
      "importExport.dialog.placeIdmlTranslationsFailed": {
        description: "Error when the 'Place translations' pass could not run.",
        placeholders: {
          fileName: "Display name of the IDML file — not translated.",
          message: "The technical reason, as reported by the app — not translated.",
        },
      },
      "importExport.upload.cellsProgress": {
        description: "Upload progress detail line on the main Upload files panel.",
        placeholders: {
          count: "Number of cells uploaded so far, already locale-formatted.",
          total: "Total cell count, already locale-formatted.",
        },
      },
      "importExport.dialog.downloadFile": {
        description: "Label of the primary download button on the Export dialog, naming the exact file it will produce.",
        placeholders: { fileName: "Filename (with extension) the download will produce — not translated." },
      },
      "importExport.dialog.structuralNoteUsfm": {
        description:
          "Appended to the USFM format's hint in the Export dialog, when this file has cells " +
          "somebody added or removed in the app. Says exactly what the export does with them. " +
          "'The verse it follows' matters: an added cell gets no verse number of its own, so " +
          "the client's numbering never changes.",
      },
      "importExport.dialog.structuralNoteDocx": {
        description:
          "The same note for a Word export: an added cell becomes its own paragraph after the " +
          "one it follows, and a removed cell's paragraph is dropped from the document.",
      },
      "importExport.dialog.structuralNotePptx": {
        description:
          "The same note for a PowerPoint export, plus the caveat that a text box has a fixed " +
          "size and does not reflow, so added content can push past the edge of a slide and " +
          "need the box resizing by hand.",
      },
      "importExport.dialog.structuralNoteUnplaceable": {
        description:
          "Shown for a format where cells cannot be added or removed at all — InDesign today, " +
          "whose layout is addressed by position so new or missing paragraphs cannot be " +
          "expressed. Reassures the reader that the export matches their original.",
      },
      "importExport.dialog.structuralNoteLegacy": {
        description:
          "Shown for a Word or PowerPoint file imported before we recorded a locator for each " +
          "paragraph. Those files are matched to the document by POSITION, where inserting or " +
          "dropping a paragraph would shift every later one onto the wrong text, so added and " +
          "removed content cannot be carried at all.",
      },
      "importExport.dialog.hiddenNoteDropped": {
        description:
          "AQU-1423. A second line beside the structural note, shown only when this file has " +
          "cells hidden in the app, for a format that can drop content (USFM, Word, " +
          "PowerPoint). 'Left out' deliberately matches the removed-cell wording — a reader " +
          "should not have to work out whether hiding and removing differ in the delivered " +
          "file, because they do not.",
      },
      "importExport.dialog.hiddenNoteKeepsOriginal": {
        description:
          "AQU-1423. The same line for a format that CANNOT drop a paragraph — InDesign, " +
          "sdbh-xml, and a Word/PowerPoint file imported before we recorded paragraph " +
          "locators. The hidden cell's original text stays in the exported file with no " +
          "translation over it, which someone handing the file to a typesetter must know.",
      },
      "importExport.dialog.nativeFormatHint": {
        description: "Caption below the primary download button, naming the file's own format.",
        placeholders: { label: "The native format's own translated label (e.g. 'USFM')." },
      },
      "importExport.dialog.formatOptionAriaLabel": {
        description: "Accessible name for one radio option in the export-format list.",
        placeholders: { label: "The format's translated label.", ext: "The format's file extension — not translated." },
      },
      "importExport.dialog.permissionRequiredAriaLabel": {
        description: "Accessible name for the permission-gate note shown when org policy forbids export.",
      },
      "importExport.dialog.validationDoesNotBlockAriaLabel": {
        description: "Accessible name for the note reassuring users that outstanding validation flags do not block export.",
      },
      "importExport.dialog.untranslatedNote": {
        description:
          "First line of the note at the top of the Export dialog, when some lines of the open file have no translation. {wontBlock} is a bold-styled phrase rendered by RichMessage.",
        placeholders: {
          count: "Number of lines with no translation in the open file.",
          wontBlock: "Bold-styled phrase reading 'won't block your export'.",
        },
      },
      "importExport.dialog.outstandingFlagsNote": {
        description:
          "Body of the non-blocking validation-flags note on the Export dialog. {wontBlock} is a bold-styled phrase rendered by RichMessage.",
        placeholders: {
          count: "Number of outstanding validation flags on the active file.",
          wontBlock: "Bold-styled phrase reading 'won't block your export'.",
        },
      },
      "importExport.dialog.formatGroupAriaLabel": {
        description: "Accessible name for the export-format radio group.",
      },
      "importExport.dialog.scopeGroupAriaLabel": {
        description: "Accessible name for the file/project scope toggle.",
      },
      "importExport.dialog.voiceFilterAriaLabel": {
        description: "Accessible name for the voice-filter select on the Export dialog.",
      },
      "importExport.dialog.voiceFilterHint": {
        description: "Hint below the voice filter once a specific voice is chosen. {voice} is bold-styled, rendered by RichMessage.",
        placeholders: { voice: "Bold-styled name of the selected cast voice." },
      },
      "importExport.dialog.contentModeAriaLabel": {
        description:
          "Accessible name for the content-mode select on the Export dialog — the control that chooses between every current translation and validated translations only (AQU-1148).",
      },
      "importExport.dialog.contentModeValidatedCount": {
        description:
          "Count shown under the content-mode select once 'Validated translations only' is chosen, so the user knows how much of the file will actually be written. 'Validated' means a cell that has met this project's validation threshold.",
        placeholders: {
          validated: "Number of cells in the current file that are validated.",
          count: "Total number of cells in the current file — the number the plural form agrees with.",
        },
      },
      "importExport.dialog.chapterFilterAriaLabel": {
        description: "Accessible name for the chapter-scope select on the Export dialog.",
      },
      "importExport.dialog.chapterFilterHint": {
        description: "Hint below the chapter scope once a single chapter is chosen. {chapter} is bold-styled, rendered by RichMessage.",
        placeholders: { chapter: "Bold-styled label of the selected chapter, e.g. 'GEN 1'." },
      },
      "importExport.dialog.filenameAriaLabel": {
        description: "Accessible name for the export filename input.",
      },
      "importExport.dialog.clipCount": {
        description: "Clip count in the audio-by-character export preview, per cast member.",
        placeholders: { count: "Number of audio clips for this cast member." },
      },
      "importExport.dialog.characterLineCount": {
        description:
          "How many lines one character has recorded, shown next to that character's name in the list of who is recorded on the Export dialog.",
        placeholders: { count: "Number of recorded lines for this character." },
      },
      "importExport.dialog.stillToRecordCount": {
        description:
          "Trailing clause on a character's row in the Export dialog's list of who is recorded, after a bullet separator: how many of that character's lines still have no recording. Reads in place as ' · 4 still to record'.",
        placeholders: { count: "Number of this character's lines that have no recording yet." },
      },
      "importExport.dialog.untimedClipCount": {
        description:
          "Trailing clause on a character's row in the Export dialog's list of who is recorded, after a bullet separator: how many of that character's recordings are on lines with no time. Reads in place as ' · 2 with no time'.",
        placeholders: { count: "Number of this character's recordings on lines with no time." },
      },
      "importExport.dialog.unrecordedCharacterCount": {
        description:
          "Clickable summary line on the Export dialog that opens the folded-away list of characters nobody has recorded a single line for yet.",
        placeholders: { count: "Number of characters with no recordings at all." },
      },
      "importExport.dialog.audioUnvalidatedNote": {
        description:
          "Amber warning in the Export dialog's Audio card, shown before the export runs: this many lines would ship a recording that nobody has validated. Does not block the export.",
        placeholders: { count: "Number of lines whose exported recording is not validated." },
      },
      "importExport.dialog.audioUnvalidatedOmittedNote": {
        description:
          "The same amber warning in the Export dialog's Audio card when the Content setting is 'Validated only': these lines have no validated recording, so the audio export leaves them silent (and omits their file from the per-line zip).",
        placeholders: { count: "Number of lines with no validated recording." },
      },
      "importExport.dialog.audioUnvalidatedLinesAria": {
        description:
          "Accessible name for the row of small line buttons under the Export dialog's unvalidated-recordings warning; each button names one line that would ship a recording nobody has validated.",
      },
      "importExport.dialog.audioUnvalidatedShowLine": {
        description:
          "Accessible name for one small line button under the Export dialog's unvalidated-recordings warning. Pressing it closes the dialog and takes the user to that line.",
        placeholders: { line: "How the file names the line: its reference (e.g. 'JHN 6:5') or 'L' and its number (e.g. 'L3'). Not translated." },
      },
      "importExport.dialog.audioUnvalidatedMore": {
        description:
          "Button after the first eight line buttons under the Export dialog's unvalidated-recordings warning, when there are more lines; pressing it shows the rest in place. Keep it very short.",
        placeholders: { count: "How many more lines are not shown yet." },
        maxLength: 16,
      },
      "importExport.dialog.untimedRecordingsNote": {
        description:
          "Warning under the Export dialog's list of who is recorded: recordings on lines with no time have no place in the exported audio and will be left out.",
        placeholders: { count: "Total number of recordings across all characters on lines with no time." },
      },
      "importExport.dialog.audioShapeGroupAriaLabel": {
        description:
          "Accessible name for the radio group choosing the shape of an audio export — one track per character, one file per recorded line, or one continuous file per chapter.",
      },
      "importExport.dialog.nothingPlaced": {
        description:
          "Shown in the audio export preview when the file's only recordings are on lines with no time, in a file that follows its source (subtitle times), so none of them can be placed in an export.",
        placeholders: { count: "Number of such recordings." },
      },
      "importExport.dialog.nothingOnMainTrack": {
        description:
          "Shown in the audio export preview when no line is recorded on a voice track " +
          "but takes are on a music or effects track (which By character and By chapter " +
          "include) or on a track no longer on the timeline (which no export includes), " +
          "so the plain 'nothing is recorded yet' would be false.",
        placeholders: { count: "How many takes are on music or effects tracks, or on tracks no longer on the timeline. Always 1 or more." },
      },
      "importExport.dialog.subtitleTargetGroupAriaLabel": {
        description:
          "Accessible name for the radio group choosing which subtitles to export: the translated lines, or the lines heard in the recorded audio.",
      },
      "importExport.dialog.lossyWarningAriaLabel": {
        description: "Accessible name for the lossy-format warning banner on the Export dialog.",
      },
      "importExport.dialog.advancedFormatsAriaLabel": {
        description: "Accessible name for the Advanced section's export-format radio group.",
      },
      "importExport.dialog.plainTextDumpDetail": {
        description:
          "Extended description of the plain-text-dump export format in the Advanced section. {whatThisLoses} is a bold-styled lead-in phrase, rendered by RichMessage.",
        placeholders: { whatThisLoses: "Bold-styled phrase reading 'What this loses:'." },
      },
      "importExport.dialog.prefixWithRef": {
        description:
          "Label for the 'include canonical ref' checkbox under the plain-text-dump option. {example} is a monospaced example reference, rendered by RichMessage.",
        placeholders: { example: "Monospaced example canonical reference ('GEN 1:1') — not translated." },
      },
      "importExport.dialog.lossyVerseCount": {
        description: "Detail line shown after a USFM export when some verses could not round-trip losslessly.",
        placeholders: { count: "Number of affected verses." },
      },
      "importExport.dialog.fidelityWarningsHeader": {
        description: "Heading of the inline-style fidelity report shown after a successful export.",
        placeholders: { count: "Number of segments that lost inline formatting." },
      },
      "importExport.dialog.andMore": {
        description: "Truncation notice at the end of the fidelity-warnings list.",
        placeholders: { count: "Number of additional warnings not shown." },
      },
      "importExport.dialog.lookLostHeader": {
        description:
          "Heading of a note shown after a Word export. Below it, each paragraph is named by its first words, " +
          "followed by the words that lost their look. Words that the translation kept unchanged keep their look, " +
          "so only changed words are listed.",
        placeholders: { count: "Number of paragraphs listed." },
      },
      "importExport.status.downloadingCount": {
        description: "Busy-status message while downloading a project-scope USFM zip, file by file.",
        placeholders: { done: "Number of files downloaded so far.", total: "Total number of files to download." },
      },
      "importExport.status.exportedFilesCount": {
        description: "Success-status message after a project-scope USFM export, or a single-file-scope USFM export whose count is 1.",
        placeholders: { count: "Number of files exported." },
      },
      "importExport.status.exportedHtmlBooks": {
        description: "Success-status message after a whole-project HTML export, which downloads a zip of one page per Bible book.",
        placeholders: { count: "Number of Bible books exported." },
      },
      "importExport.status.skippedNonBookFiles": {
        description: "Second half of the whole-project HTML export success message, appended after exportedHtmlBooks when some files were left out. Starts with a comma because it continues that sentence.",
        placeholders: { count: "Number of files skipped because they are not USFM Bible books." },
      },
      "importExport.status.skippedOlderImports": {
        description: "Second half of the USFM project-export success message, appended after exportedFilesCount when some files were skipped.",
        placeholders: { count: "Number of files skipped because they predate round-trip export support." },
      },
      "importExport.status.exportedFile": {
        description: "Success-status message after a single-file USFM export.",
        placeholders: { fileName: "Name of the exported file — not translated." },
      },
      "importExport.status.downloadedNoTranslations": {
        description: "Success-status message after a DOCX/PPTX round-trip export that had no translations to inject.",
        placeholders: { fileName: "Name of the downloaded file — not translated." },
      },
      "importExport.status.downloadedParagraphsTranslated": {
        description: "Success-status message after a DOCX/PPTX/IDML round-trip export that injected at least one translated paragraph.",
        placeholders: { fileName: "Name of the downloaded file — not translated.", count: "Number of paragraphs translated." },
      },
      "importExport.status.downloadedIdmlUnchanged": {
        description: "Success-status message after an IDML export with no translations — the original bytes were returned unchanged.",
        placeholders: { fileName: "Name of the downloaded file — not translated." },
      },
      "importExport.status.idmlLinesLeftOut": {
        description:
          "Second sentence of the success status after an IDML export, shown only when some " +
          "translated lines belong to paragraphs the InDesign package does not have (a file " +
          "whose source a link replaced keeps the lines only it had) and so were left out of " +
          "the download. Ends with the list of those lines' labels.",
        placeholders: {
          count: "How many translated lines were left out; governs the plural form.",
          labels: "Comma-separated cell labels of the lines left out, as the editor shows them — not translated.",
        },
      },
      "importExport.status.decodingPercent": {
        description:
          "Progress line in the toast that runs while the per-character audio " +
          "export decodes an episode's recordings. Shown instead of the counted " +
          "form once the run is long enough to be worth a percentage; the dash " +
          "separates the activity from the number.",
        placeholders: {
          pct: "Whole-number percentage of recordings decoded so far, 0-100.",
        },
      },
      "importExport.status.decodingCount": {
        description: "Busy-status message while decoding audio clips for the audio-by-character export.",
        placeholders: { done: "Number of clips decoded so far.", total: "Total number of clips to decode." },
      },
      "importExport.status.exportedAudioByCharacterWithSkipped": {
        description: "Success-status message after an audio-by-character export where some clips were skipped (missing audio).",
        placeholders: { count: "Number of clips skipped." },
      },
      "importExport.dialog.includeChapterHeadings": {
        description:
          "Checkbox on the chapter-audio export. On stitches each chapter or section heading's " +
          "recording into that chapter's file. Off leaves headings out so the file is verses only. " +
          "The choice is remembered with the rest of the export dialog.",
      },
      "importExport.dialog.includeChapterHeadingsHint": {
        description:
          "Hint under the include-chapter-headings checkbox, saying headings play in reading order " +
          "when the box is on and that an unchecked box exports verses only.",
      },
      "importExport.dialog.lineAudioWav": {
        description:
          "Checkbox on the Audio by line export. On re-encodes every recording as an uncompressed WAV " +
          "file; off copies each recording in the format it was saved in. '16-bit, 48 kHz, mono' is " +
          "the technical audio format a broadcast studio asks for — keep the numbers and units as they " +
          "are. The choice is remembered with the rest of the export dialog.",
      },
      "importExport.dialog.monoLoudness": { description: "Label of an option in the Export dialog's audio settings: how loud evened-out mono takes are written. Two choices follow.", maxLength: 32 },
      "importExport.dialog.monoLoudnessHeard": { description: "Choice for 'Mono loudness' (the default): mono takes at the loudness people hear them at (played on both speakers).", maxLength: 32 },
      "importExport.dialog.monoLoudnessMeter": { description: "Choice for 'Mono loudness': mono takes written about 3 dB louder, so a loudness meter that counts the one channel once reads the target.", maxLength: 48 },
      "importExport.dialog.monoLoudnessHeld": { description: "Shown in amber under 'Mono loudness' when the meter reading is picked: how many evened-out takes can't be raised the extra 3 dB (they would distort, or the raise would pass the 12 dB limit that keeps hiss down).", placeholders: { count: "How many takes." } },
      "importExport.dialog.monoLoudnessInfoLabel": { description: "Screen-reader name of the (i) beside 'Mono loudness'; it opens the explanation." },
      "importExport.dialog.episodeLayout": { description: "Label of a full-episode export option: what happens when a line's recording is longer than the time its line has before the next one starts. Two choices follow.", maxLength: 40 },
      "importExport.dialog.episodeLayoutNoOverlap": { description: "Choice for 'When a line runs long': start the next line just after the long recording ends, so two voices are never heard at once.", maxLength: 40 },
      "importExport.dialog.episodeLayoutNoOverlapHint": { description: "Small explanation under 'Push the next line later'." },
      "importExport.dialog.episodeLayoutTimed": { description: "Choice for 'When a line runs long' (the default): every line starts exactly at its original time, even if the line before it is still playing.", maxLength: 40 },
      "importExport.dialog.episodeLayoutTimedHint": { description: "Small explanation under 'Keep every line at its own time': it keeps sync with the original video, but overlapping lines are heard together." },
      "importExport.dialog.episodePreview": { description: "Button in the full-episode export: builds the whole episode audio and plays it in the dialog, without downloading it.", maxLength: 40 },
      "importExport.dialog.episodePreviewAgain": { description: "The same button after a preview was built: builds it again (for example after changing a setting or a take).", maxLength: 40 },
      "importExport.dialog.episodePreviewPlayer": { description: "Screen-reader name of the audio player that plays the full-episode preview." },
      "importExport.status.episodePreviewReady": { description: "Status/toast shown when the full-episode preview has been built and can be played in the export dialog." },
      "importExport.dialog.monoLoudnessInfo": { description: "The explanation the (i) beside 'Mono loudness' opens: why a mono file measures 3 dB under how it sounds, and when to pick the meter reading." },
      "importExport.dialog.lineAudioWavHint": {
        description:
          "Hint under the convert-to-WAV checkbox on the Audio by line export: the WAV files are for " +
          "broadcast delivery, and leaving the box unchecked keeps each recording as it was saved, " +
          "which can mean a compressed file or a lower sample rate, unless the recording is changed " +
          "in the export anyway (trimmed, cut, its own volume or fades, turned down so it does not " +
          "pass full volume, or damaged samples silenced).",
      },
      "importExport.dialog.audioFormat": {
        description: "Label of the file-format menu in the Audio export (Full episode, By character, By chapter). Its choices are the file kinds WAV, MP3 and M4A, shown as they are; small menus beside it hold the chosen kind's settings.",
      },
      "importExport.dialog.audioFormatInfoLabel": {
        description: "Screen-reader name of the (i) beside 'Format'; it opens a note about the chosen format.",
      },
      "importExport.dialog.audioFormatMp3Info": {
        description: "Note that opens under the (i) when MP3 is chosen: why the line above it says to use WAV for a mix under picture. 'MP3' and 'WAV' are file kinds: keep them.",
      },
      "importExport.dialog.audioFormatBitDepth": {
        description: "Label of the small menu beside 'Format' that chooses a WAV file's bit depth (16-bit or 24-bit). The usual audio term.",
        maxLength: 14,
      },
      "importExport.dialog.audioFormatSampleRate": {
        description: "Label of the small menu beside 'Format' that chooses the audio file's sample rate (48 kHz or 44.1 kHz). The usual audio term.",
        maxLength: 14,
      },
      "importExport.dialog.audioFormatChannels": {
        description: "Label of the small menu beside 'Format' that chooses mono or stereo audio. The usual audio term.",
        maxLength: 14,
      },
      "importExport.dialog.audioFormatQuality": {
        description: "Label of the small menu beside 'Format' that chooses an MP3's bit rate (64, 96, 128 or 192 kbit/s): higher sounds better and makes a bigger file.",
        maxLength: 14,
      },
      "importExport.dialog.audioFormatMono": {
        description: "A choice in the Channels menu of the audio export: one channel. The usual audio term.",
        maxLength: 12,
      },
      "importExport.dialog.audioFormatStereo": {
        description: "A choice in the Channels menu of the audio export: two channels, left and right. The usual audio term.",
        maxLength: 12,
      },
      "importExport.dialog.audioFormatBits": {
        description: "A choice in the Bit depth menu of the audio export, like '24-bit'.",
        placeholders: { n: "The bit depth, 16 or 24." },
        maxLength: 12,
      },
      "importExport.dialog.audioFormatKhz": {
        description: "A choice in the Sample rate menu of the audio export, like '44.1 kHz'. 'kHz' is the unit symbol.",
        placeholders: { n: "The rate in kilohertz, 48 or 44.1, already written in the reader's number format." },
        maxLength: 12,
      },
      "importExport.dialog.audioFormatKbps": {
        description: "A choice in the Quality menu of an MP3 export, like '128 kbit/s'. 'kbit/s' is the unit symbol (kilobits a second).",
        placeholders: { n: "The bit rate in kilobits a second: 64, 96, 128 or 192." },
        maxLength: 14,
      },
      "importExport.dialog.audioFormatMp3Line": {
        description: "One short line under the format menus while MP3 is chosen: a mix that must line up with a film should be exported as WAV, not MP3. 'MP3' is implied; 'WAV' is a file kind: keep it.",
      },
      "importExport.dialog.chapterStitchPreview": {
        description:
          "One-line preview under the chapter-audio export option, counting how many verse " +
          "recordings will be stitched and how many chapter files that produces.",
        placeholders: {
          clips: "Number of verse recordings that will be included.",
          chapters: "Number of chapter files the export will produce.",
        },
      },
      "importExport.status.exportedCharacterTracks": {
        description: "Success-status message after an Audio by character export: one file was written for each character (and each music or effects track). A full sentence; notes may follow it.",
        placeholders: { count: "Number of audio files written." },
      },
      "importExport.status.exportedRecordings": {
        description: "Success-status message after an Audio by line export: one file was written for each recording. A full sentence; notes may follow it.",
        placeholders: { count: "Number of audio files written." },
      },
      "importExport.status.audioExportedWithNotes": {
        description: "The status line after an audio export when there is something to know about it: the success sentence, then the notes, joined by semicolons, as one sentence after it.",
        placeholders: {
          exported: "The success sentence, already translated, ending with its full stop (e.g. \"Exported 3 character tracks.\").",
          notes: "One or more notes, already translated, each starting with a number, joined by semicolons (e.g. \"2 recordings could not be read (L3, L4), so their lines are silent or have no file\").",
        },
      },
      "importExport.status.audioLeftOutNoTime": {
        description: "A note in the status line after an audio export: recordings on lines that have no time were left out of the export, because a line with no time has no place in it.",
        placeholders: { count: "Number of recordings left out." },
      },
      "importExport.status.audioLeftOutNotASection": {
        description: "A note in the status line after an audio export of a file made of the sections of one imported recording, played following its recordings: recordings on lines that are not one of those sections were left out, because the file plays only its sections, end to end.",
        placeholders: { count: "Number of recordings left out." },
      },
      "importExport.status.audioNoneInSections": {
        description: "Error-status message when an audio export has nothing to write because every recording is on a line that is not a section of the file's recording (a file made of the sections of one imported recording, played following its recordings), so none has a place.",
        placeholders: { count: "Number of recordings." },
      },
      "importExport.dialog.episodeEstimate": {
        description:
          "Shown under the full-episode audio export option and in its confirm step: what the " +
          "one exported audio file will be, before the person starts it.",
        placeholders: {
          count: "Length of the audio file in whole minutes.",
          size: "The file's size, already formatted with its unit (for example 300 MB).",
          time: "A full sentence saying how long the export usually takes.",
        },
      },
      "importExport.status.episodeVoicesOnly": {
        description:
          "Error-status message when a Full episode audio export has nothing to write because every recording in the " +
          "file is on a music or effects track. Full episode is one file of the voices only (the main voice track and " +
          "any added voice tracks), so it leaves those tracks out; the other audio exports in the same dialog carry them.",
      },
      "importExport.dialog.episodeEstimateTime": {
        description:
          "A sentence placed after the full-episode export's size estimate, saying how long " +
          "building the file usually takes.",
        placeholders: { count: "Estimated preparation time in whole minutes." },
      },
      "importExport.status.exportedAudioChapters": {
        description:
          "Success-status message after stitching verse recordings into one continuous file per chapter.",
        placeholders: { count: "Number of chapter audio files exported." },
      },
      "importExport.status.audioTooLong": {
        description:
          "Error-status message when an audio export is refused before it starts because one of its files would be longer than its audio file format can hold.",
        placeholders: {
          hours: "How long the file would be, in hours, already locale-formatted with one decimal.",
          format: "The audio file format's plain name, e.g. \"WAV, 16-bit, 48 kHz, mono\".",
          maxHours: "The longest file the format can hold, in hours, already locale-formatted with one decimal.",
        },
      },
      "importExport.dialog.audioFilmLengthUnknown": {
        description:
          "Note in the Export window's Audio card when no length is stored for the file's film (a film linked from a web address, or one whose length could not be measured when it was imported): the exported tracks and chapter files end at the file's last line instead of running to the end of the film.",
      },
      "importExport.status.audioWriteFailed": {
        description: "Error-status message when an audio export stops part-way because the browser ran out of memory, or of the storage it keeps the export's pieces in (a full disk, a private window), so no zip was made.",
      },
      "importExport.status.audioCannotWrite": {
        description: "Error-status message when this browser has no encoder for the chosen audio file format, so nothing was exported.",
        placeholders: { format: "The audio file format's short name, e.g. \"M4A\" or \"MP3\" (not translated)." },
      },
      "importExport.status.audioNonePlaced": {
        description:
          "Error-status message when an audio export has nothing to write because every recording is on a line with no time, so none has a place in it.",
        placeholders: { count: "Number of recordings, all on lines with no time." },
      },
      "importExport.status.audioNoneReadable": {
        description: "Error-status message when none of a file's recordings could be read, so an audio export would be empty.",
        placeholders: { count: "Number of recordings, none of which could be read." },
      },
      "importExport.status.audioNoneExportable": {
        description:
          "Error-status message when an audio export has nothing to write for more than one reason: some recordings are not validated, some could not be read, some are on lines that have no place in the file.",
        placeholders: {
          count: "Number of recordings in the file.",
          withheld: "How many are not validated (with Validated translations only chosen).",
          unreadable: "How many could not be read.",
          unplaced: "How many are on lines with no place in the file: lines with no time, or lines that are not sections of the file's recording.",
        },
      },
      "importExport.status.audioUnreadable": {
        description:
          "Part of the status message after an audio export, naming the lines whose recordings could not be read. Nothing was put in their place: each such line is silent in the mixed files, or has no file of its own.",
        placeholders: {
          count: "Number of recordings that could not be read.",
          lines: "The lines, comma-separated, each by its reference (\"JHN 6:5\") or its number (\"L3\").",
        },
      },
      "importExport.status.audioUnreadHereCopied": {
        description:
          "Part of the status message after an Audio by line export with \"Convert every recording to WAV\" unticked, only when it happened: " +
          "recordings this browser could not decode (an audio format it does not support, such as a phone voice note in some browsers) " +
          "were put in the zip exactly as they were saved, so none is lost, but the export could not measure how long they are. " +
          "Said apart from recordings that are missing.",
        placeholders: {
          count: "Number of recordings copied this way.",
          lines: "The lines, comma-separated, each by its reference (\"JHN 6:5\") or its number (\"L3\").",
        },
      },
      "importExport.status.audioUnreadHereNotConverted": {
        description:
          "Part of the status message after an Audio by line export with \"Convert every recording to WAV\" ticked, only when it happened: " +
          "recordings this browser could not decode could not be converted, so they are not in the zip. It names the two ways out: " +
          "untick the box (its label, \"Convert every recording to WAV\", shortened to \"Convert to WAV\") to get them as they were saved, " +
          "or export from another browser. Said apart from recordings that are missing.",
        placeholders: {
          count: "Number of recordings this browser could not read.",
          lines: "The lines, comma-separated, each by its reference (\"JHN 6:5\") or its number (\"L3\").",
        },
      },
      "importExport.status.audioNoneReadableHere": {
        description:
          "Error-status message when an Audio by line export with \"Convert every recording to WAV\" ticked has nothing to write because " +
          "this browser could decode none of the recordings, so none could be converted. It names the two ways out: untick the box (its label " +
          "shortened to \"Convert to WAV\") to get them as they were saved, or export from another browser.",
        placeholders: { count: "Number of recordings, none of which this browser could read." },
      },
      "importExport.status.audioTurnedDown": {
        description:
          "Part of the status message after an audio export, after a dash or a semicolon, only when it happened: files of one voice (a character's track, a chapter of one reader, one recording) whose sound would have passed full volume were each turned down as a whole by one amount, which the export's list (manifest.csv) states for each file; this gives how many and the largest amount.",
        placeholders: {
          count: "Number of files turned down.",
          db: "The largest amount any file was turned down, in decibels, already locale-formatted with one decimal (e.g. \"3.1\").",
        },
      },
      "importExport.status.audioDamageSilenced": {
        description:
          "Part of the status message after an audio export, after a dash or a semicolon, only when it happened: samples of a recording that were damaged (not a number, or far louder than any recording can be, from a broken file) were written as silence, one sample each, so they could not change the rest of the sound.",
        placeholders: { count: "Number of damaged samples silenced, across every file." },
      },
      "importExport.status.audioNothingApproved": {
        description:
          "Error-status message when an audio export was asked for validated recordings only and none of the file's recordings is validated, so no file is written.",
        placeholders: { count: "Number of recordings in the export, none of them validated." },
      },
      "importExport.status.couldNotLoadProject": {
        description: "Error-status message when loading all project files for a project-scope export fails.",
        placeholders: { message: "Raw underlying error message." },
      },
      "importExport.status.reinjectedTranslations": {
        description: "First half of the SDBH XML export success message, naming how many translations and senses were reinjected.",
        placeholders: {
          translations: "Number of translated cells reinjected, already locale-formatted.",
          senses: "Number of lexicon senses touched, already locale-formatted.",
        },
      },
      "importExport.status.glossWarnings": {
        description: "Optional second half of the SDBH XML export success message, appended after reinjectedTranslations when gloss warnings occurred.",
        placeholders: { count: "Number of gloss warnings." },
      },
      "importExport.status.downloadedMetadataCsvRows": {
        description: "Success-status message after a project-scope metadata-CSV export.",
        placeholders: { fileName: "Name of the downloaded file — not translated.", count: "Number of data rows in the CSV." },
      },
      "importExport.status.buildingZip": {
        description: "Busy-status message while building a project-scope export zip.",
        placeholders: { count: "Number of files being zipped." },
      },
      "importExport.status.downloadedFilesCount": {
        description: "Success-status message after a project-scope client-side (non-USFM) export.",
        placeholders: { count: "Number of files exported." },
      },
      "importExport.status.characterSheetsNoCues": {
        description: "Error-status message when the character sheets export is asked of a file with no audio cues imported: there is only the one sheet the file already has, so nothing to reconcile.",
      },
      "importExport.status.buildingCharacterSheets": {
        description: "Busy-status message while the character sheets spreadsheet is being built.",
      },
      "importExport.status.reportNoSubtitleFiles": {
        description: "Error-status message when the project report is asked of a project with no subtitle files.",
      },
      "importExport.status.reportReadingProject": {
        description: "Busy-status message when the project report starts reading the project's files.",
      },
      "importExport.status.reportReadingFile": {
        description: "Busy-status message while the project report reads one file after another.",
        placeholders: {
          fileName: "The file being read, by its name (not translated).",
          done: "How many files have been read so far.",
          total: "How many files the report reads.",
        },
      },
      "importExport.status.reportNoneReadable": {
        description: "Error-status message when the project report could read none of the project's files; the reason is the first file's.",
        placeholders: { count: "Number of files.", reason: "Why the first one could not be read, as the server said it (may be in English)." },
      },
      "importExport.status.reportNoneReadableNoReason": {
        description: "Error-status message when the project report could read none of the project's files and no reason was given.",
        placeholders: { count: "Number of files." },
      },
      "importExport.status.reportedFiles": {
        description: "Success-status message after the project report was downloaded: how many files it covers. Another clause may follow after a semicolon.",
        placeholders: { count: "Number of files the report covers." },
      },
      "importExport.status.reportFilesUnreadable": {
        description: "Second half of the project report's success message, after a semicolon: some files could not be read, and the report itself lists them.",
        placeholders: { count: "Number of files that could not be read." },
      },
      "importExport.status.downloadedFile": {
        description: "Success-status message after a single-file client-side export (txt/md/tsv/csv/xlf/tmx/vtt/srt/plain-text-dump/metadata-csv).",
        placeholders: { fileName: "Name of the downloaded file — not translated." },
      },
      "importExport.errors.originalMissing": {
        description:
          "Toast when Download original fails because the stored blob pointer exists but the bytes are gone from storage. Tells the user to re-import.",
      },
      "importExport.errors.ebibleEmptyCorpus": {
        description: "Thrown when a chosen eBible translation's corpus file downloads but contains no text (often copyright-restricted).",
        placeholders: { title: "Title of the eBible translation the user chose — not translated." },
      },
      "importExport.errors.noImportableContent": {
        description: "Thrown when a parsed file produced zero usable content for its detected format.",
        placeholders: { fileName: "Name of the file — not translated.", fileType: "Detected format name (e.g. 'usfm') — not translated." },
      },
      "importExport.errors.sandboxFallbackFailed": {
        description:
          "Thrown when both the primary parse attempt and the AI-assisted sandbox fallback fail. {primary} and {fallback} are raw upstream error messages, interpolated as data, not translated.",
        placeholders: { primary: "Raw message from the primary parse failure.", fallback: "Raw message from the sandbox fallback failure." },
      },
      "importExport.errors.importCouldNotPublish": {
        description: "Thrown when every file in a batch failed to publish; {reason} is the first failure's raw reason, interpolated as data.",
        placeholders: { reason: "Raw failure reason for the first file — not translated." },
      },
      "importExport.errors.filesTooLarge": {
        description: "Import error for a file, a ZIP or a folder that is over a size limit. For a ZIP the limit counts its contents once unpacked.",
        placeholders: { limit: "The limit in megabytes, a plain number such as 95 or 512." },
      },
      "importExport.errors.oneFileTooLarge": {
        description: "Import error for a ZIP or folder that holds one file over the size limit.",
        placeholders: { limit: "The limit in megabytes, a plain number such as 128." },
      },
      "importExport.errors.tooManyFiles": {
        description: "Import error for a ZIP or folder with more files in it than the app will open.",
        placeholders: { limit: "The largest number of files allowed, e.g. 10000." },
      },
      "importExport.errors.archiveUnsafe": {
        description: "Import error for a ZIP-based file (Word, PowerPoint, Excel, EPUB, Paratext ZIP) whose contents list is broken or suspicious. The person cannot repair it, only export it again from the program that made it.",
      },
      "importExport.errors.bibleLibraryUnavailable": {
        description: "Import error when an online library of Bible translations (the eBible Corpus or Hello AO) does not answer or refuses the download for now.",
      },
      "importExport.errors.bibleNotInLibrary": {
        description: "Import error when the chosen Bible translation has no file in the eBible Corpus, an online collection of Bible texts. \"eBible Corpus\" is a name; keep it.",
      },
      "importExport.errors.youTubeLinkNeeded": {
        description: "Error under the form that imports a YouTube video's caption file, shown when the link box is empty or holds something else.",
      },
      "importExport.errors.linkedVideoNameNeeded": {
        description: "Error under the form that imports a YouTube video's caption file, shown when the name box for the video is empty.",
      },
      "importExport.errors.captionFileNeeded": {
        description: "Error under a caption import form when no file, or a file of another type, was chosen. VTT, SRT and SBV are file formats; keep them.",
      },
      "importExport.errors.captionsHaveNoText": {
        description: "Error under the form that imports a YouTube video's caption file, shown when the caption file has no lines with times in it.",
      },
      "importExport.errors.captionFileNameNeeded": {
        description: "Error under the form that imports a YouTube video's caption file, shown when the caption file has no name before its extension.",
      },
      "importExport.errors.trackNameNeeded": {
        description: "Error in the dialog that imports captions as a timeline track, when the track name is empty or too long.",
      },
      "importExport.errors.trackNeeded": {
        description: "Error in the dialog that imports captions as a timeline track, when \"overwrite\" is on but no existing track is chosen.",
      },
      "importExport.errors.driveDidNotOpen": {
        description: "Shown in the Google Drive import panel when Google's sign-in or file picker fails to load. \"Google Drive\" is a product name.",
      },
      "importExport.errors.driveSignInFailed": {
        description: "Shown in the Google Drive import panel when the person closes the Google sign-in window or Google refuses it.",
      },
      "importExport.errors.driveFolderFailed": {
        description: "Shown in the Google Drive import panel when listing the files of the chosen folder fails.",
      },
      "importExport.errors.driveFileFailed": {
        description: "Shown in the Google Drive import panel when one of the chosen files fails to download.",
        placeholders: { fileName: "Name of the file, not translated." },
      },
      "importExport.errors.driveTooManyFiles": {
        description: "Shown in the Google Drive import panel when the chosen folders hold too many files.",
        placeholders: { limit: "The largest number of files allowed, e.g. 500." },
      },
      "importExport.errors.driveSheetsUnsupported": {
        description: "Reason beside a file that was skipped in a Google Drive import. \"Google Sheets\" is a product name.",
      },
      "importExport.errors.driveSlidesUnsupported": {
        description: "Reason beside a file that was skipped in a Google Drive import. \"Google Slides\" is a product name.",
      },
      "importExport.errors.driveTypeUnsupported": {
        description: "Reason beside a file that was skipped in a Google Drive import, such as a Google Form or Drawing.",
      },
      "importExport.errors.fileTypeUnsupported": {
        description: "Reason beside a file that was skipped in a Google Drive import.",
        placeholders: { extension: "The file extension with its dot, e.g. .zip." },
      },
      "importExport.errors.fileTypeUnknown": {
        description: "Reason beside a file with no extension that was skipped in a Google Drive import.",
      },
      "importExport.errors.emptyFile": {
        description: "Thrown when a selected file has zero bytes.",
        placeholders: { fileName: "Name of the empty file — not translated." },
      },
      "importExport.errors.pdfScanned": {
        description: "Shown when a PDF dropped on import holds only scanned page images, so there is no text to import. Aquilla does not read text out of images.",
      },
      "importExport.errors.pdfEmpty": {
        description: "Shown when a PDF dropped on import has no text and no images: an empty document.",
      },
      "importExport.errors.pdfPassword": {
        description: "Shown when a PDF dropped on import needs a password to open. The person removes the password (in the program that made it) and imports it again.",
      },
      "importExport.errors.pdfUnreadable": {
        description: "Shown when a PDF could not be read: damaged, not really a PDF, or broken partway through (any error once it is open).",
      },
      "importExport.errors.pdfReaderFailed": {
        description: "Shown when the app's PDF reader itself failed to load (often a page left open across an update), so the PDF was not read. Reloading the page fixes it; the PDF is not at fault.",
      },
      "importExport.status.pdfFellBackToWord": {
        description: "Shown after a PDF export when this browser cannot print (for example a browser built into another app, such as Facebook or Instagram), so the app saved the translation as a Word file instead. Word and Pages are the programs; the person opens the file there and saves it as a PDF.",
      },
      "importExport.status.pdfChooseSaveAsPdf": {
        description: "Shown after the person exports as PDF: the browser's print window has opened with the translation laid out as pages. \"Save as PDF\" is the browser's own choice in that window (in Chrome it is under Destination; on a phone it may be under Share), so use the name the browser shows in your language.",
      },
      "importExport.format.pdfPrint.label": {
        description: "An export format: the translation as a PDF file. The app opens the browser's print window and the person saves the PDF from there. Keep \".pdf\" as is.",
      },
      "importExport.format.pdfPrint.description": {
        description: "Explains the PDF export format. \"Save as PDF\" is the browser's own choice in its print window; use the name the browser shows in your language. \"Notes\" are the translation's footnotes, which the PDF lists after the text.",
      },
      "importExport.errors.pdfReaderSlow": {
        description: "Shown when the app's PDF reader was still downloading after two minutes (a slow or weak network), so the PDF was not read yet. The PDF is not at fault; importing it again keeps waiting on the same download.",
      },
      "importExport.errors.pdfTooComplex": {
        description: "Shown when a PDF takes too long to read, so the app stopped reading it. The cause is either the file (damaged, or deliberately crafted) or a slow device such as an old iPad. A faster computer, or saving it again from the program that made it (Word, InDesign…), usually works.",
      },
      "importExport.errors.pdfServerRefused": {
        description: "Shown in the rule import or the Knowledge Base when the server refused a PDF because the app had not read it first (a page left open across an update). Reloading the page fixes it.",
      },
      "importExport.errors.unsupportedFileTypeSignIn": {
        description: "Thrown when a file's format can't be detected and the user isn't signed in for AI-assisted detection.",
        placeholders: { fileName: "Name of the file — not translated." },
      },
      "importExport.errors.obsDownloadIncomplete": {
        description: "Thrown when some Open Bible Stories files failed to download. {files} is a raw '<name> (<status>)' data list, interpolated as-is.",
        placeholders: { files: "Comma-separated list of failed filenames with their HTTP status — not translated." },
      },
      "importExport.errors.helloaoNoVerses": {
        description: "Thrown when a helloao.org translation downloads but the selected books produced no verses.",
        placeholders: { title: "Title of the translation the user chose — not translated." },
      },
      "importExport.errors.tnNoValidRowsWithSkipped": {
        description: "Thrown when a Translation Notes TSV parsed to zero valid rows, and some rows were skipped for a known reason (missing reference).",
        placeholders: { count: "Number of rows skipped for missing a canonical reference." },
      },
      "importExport.errors.tnFileNameHoldsBooks": {
        description:
          "Thrown when a Translation Notes file gives its rows only chapter and verse (as unfoldingWord's files do) and its file name holds more than one book code, so the book can't be read from the name (for example tn_GEN_rev.tsv). Shown instead of the 'no valid note rows' message.",
        placeholders: {
          books: "The book codes found in the file name, comma-separated (e.g. 'GEN, REV') — not translated.",
          example: "A file name naming one book the person could rename to (e.g. 'tn_GEN.tsv') — not translated.",
        },
      },
      "importExport.errors.tnFileNameNoBook": {
        description:
          "Thrown when a Translation Notes file gives its rows only chapter and verse (as unfoldingWord's files do) and its file name doesn't give one book where unfoldingWord puts it: right after 'tn' (tn_GEN.tsv) or as 'NN-BOOK' at the start (01-GEN.tsv). The name may hold no book at all, or one in another place (GEN_tn.tsv), so the sentence says how it falls short, not that it has no book. Shown instead of the 'no valid note rows' message. 'tn_GEN.tsv' is an example file name: keep it as it is.",
      },
      "importExport.errors.biblicaNoStudyNotes": {
        description: "Thrown when a Biblica IDML package parses successfully but contains no study-note paragraphs.",
        placeholders: { fileName: "Name of the file — not translated." },
      },
      "importExport.errors.invalidIdmlPackage": {
        description: "Thrown when an uploaded file claiming to be IDML doesn't have a ZIP header.",
        placeholders: { fileName: "Name of the file — not translated." },
      },
      "importExport.errors.mediaFileTooLarge": {
        description:
          "Thrown when an audio/video file exceeds the media import size ceiling. The ceiling " +
          "is interpolated from MAX_AUDIO_OBJECT_BYTES so the number cannot drift out of the " +
          "copy again when the cap moves (AQU-1975).",
        placeholders: {
          fileName: "Name of the file — not translated.",
          limit: "The media import ceiling, already formatted (e.g. '2 GB') — not translated.",
        },
      },
      "importExport.errors.couldNotDecodeAudio": {
        description: "Thrown when the browser's Web Audio API fails to decode an uploaded audio/video file.",
        placeholders: { fileName: "Name of the file — not translated." },
      },
      "importExport.errors.sourceUploadTooLarge": {
        description: "Thrown when a source artifact upload exceeds the server-side size ceiling.",
        placeholders: { maxSize: "The size limit, already formatted (e.g. '95.0 MB') — not translated." },
      },
      "importExport.errors.unchainableTargetCells": {
        description:
          "Thrown when a target import is asked to fill lines that have no event to " +
          "attach a translation to, so none of them can be saved. Aquilla chains every " +
          "translation onto the line's latest event; a line whose events are not known " +
          "to the app yet — usually because the chosen language's lines had not finished " +
          "loading — cannot be chained, and the import is abandoned whole rather than " +
          "saving part of it. The closing sentence is the remedy: reopen the file so the " +
          "lines load, then import again.",
        placeholders: {
          count: "How many of the selected lines could not be chained.",
          total: "How many lines the user selected for import in total.",
        },
      },
      "importExport.errors.oversizedCells": {
        description:
          "Thrown before any upload when one or more parsed cells exceed the server's " +
          "per-cell text ceiling, so the user learns which sections are too big instead " +
          "of waiting out a full upload that ends in a raw HTTP 413. The closing " +
          "sentence is the remedy: break the oversized section up in the original " +
          "document and re-import.",
        placeholders: {
          count: "Number of oversized cells found.",
          fileName: "Name of the file being imported — not translated.",
          maxSize: "The per-cell limit, already formatted (e.g. '256 KB') — not translated.",
          cells:
            "Pre-joined list of the offending cells, each already rendered by " +
            "oversizedCellSource / oversizedCellTarget — not translated.",
        },
      },
      "importExport.errors.oversizedCellSource": {
        description:
          "One entry in the oversized-cell list, for a cell whose SOURCE text is too " +
          "big. Reads as a label followed by which side is at fault and how large it " +
          "is; a fragment inside a sentence, so it takes no closing full stop.",
        placeholders: {
          label: "Canonical Scripture reference, or '#12' for the cell's position — not translated.",
          size: "The cell's size, already formatted (e.g. '412 KB') — not translated.",
        },
      },
      "importExport.errors.oversizedCellTarget": {
        description:
          "One entry in the oversized-cell list, for a cell whose pre-filled TRANSLATION " +
          "is too big (paired imports carry both sides). Same shape as the source " +
          "variant; a fragment inside a sentence, so it takes no closing full stop.",
        placeholders: {
          label: "Canonical Scripture reference, or '#12' for the cell's position — not translated.",
          size: "The cell's size, already formatted (e.g. '412 KB') — not translated.",
        },
      },
      "importExport.errors.oversizedCellsMore": {
        description:
          "Final entry in the oversized-cell list when more cells are oversized than the " +
          "message names individually. A fragment appended after the listed ones, so it " +
          "takes no closing full stop.",
        placeholders: { count: "How many oversized cells are not listed individually." },
      },
      "importExport.errors.sourceUploadNetworkFailed": {
        description:
          "Thrown when the source-upload PUT fails at the network level (offline, DNS, etc.), before any HTTP response. {detail} is the raw underlying error, interpolated as data.",
        placeholders: { detail: "Raw network-error message — not translated." },
      },
      "importExport.errors.artifactBindingNetworkFailed": {
        description:
          "Thrown when binding an already-uploaded artifact to another file fails at the network level. {detail} is the raw underlying error, interpolated as data.",
        placeholders: { detail: "Raw network-error message — not translated." },
      },
      "importExport.errors.sourceUploadRefused": {
        description:
          "Thrown when the server answers the source-upload request with an error " +
          "status, shown in red in the import dialog. {reason} is a complete sentence " +
          "that is already in the user's language — the app's own wording for that " +
          "status, such as \"Your session expired — sign in again.\" or \"You are " +
          "Contributor here. Project Lead is required.\" — or, for a validation " +
          "refusal, the server's short raw reason.",
        placeholders: {
          reason:
            "A sentence already translated elsewhere, or raw server text — not " +
            "translated here.",
        },
      },
      "importExport.errors.artifactBindingRefused": {
        description:
          "Thrown when the server answers the request to bind an already-uploaded " +
          "artifact to another file with an error status. Same shape as " +
          "importExport.errors.sourceUploadRefused: {reason} is a complete sentence " +
          "already in the user's language, or a validation refusal's short raw reason.",
        placeholders: {
          reason:
            "A sentence already translated elsewhere, or raw server text — not " +
            "translated here.",
        },
      },
      "importExport.manifestWarnings.duplicateCanonicalRef": {
        description:
          "Per-unit manifest-normalization warning when the same canonical Scripture " +
          "reference (e.g. 'GEN 1:1') is assigned to more than one imported unit — not " +
          "yet surfaced by any panel, see the section note above `keys.importExport." +
          "manifestWarnings.emptySource`.",
        placeholders: { ref: "The duplicated canonical reference (e.g. 'GEN 1:1') — not translated." },
      },
      "importExport.dialog.finishSaveFailed": {
        description:
          "Inline retryable error shown when the final project handoff after an import fails (e.g. closing the dialog, or dismissing the partial-import result screen).",
        placeholders: { message: "Raw underlying error message." },
      },
      "importExport.dialog.saveFailed": {
        description: "Inline retryable error shown when confirming the post-import direction prompt fails to save.",
        placeholders: { message: "Raw underlying error message." },
      },
      "importExport.googleDrive.willImportCount": {
        description: "Heading above the accepted-files list on the Google Drive picker's pre-import summary screen.",
        placeholders: { count: "Number of files that will be imported." },
      },
      "importExport.googleDrive.skippedCount": {
        description:
          "Heading above the skipped-files list on the Google Drive picker's pre-import summary screen, shown only when at least one item was skipped.",
        placeholders: { count: "Number of files that were skipped." },
      },
      "importExport.googleDrive.importButton": {
        description: "Primary button on the Google Drive picker's pre-import summary screen that starts the download.",
        placeholders: { count: "Number of files that will be downloaded and imported." },
      },
      "importExport.googleDrive.downloadingProgress": {
        description: "Progress line shown while files picked from Google Drive are being downloaded into the browser.",
        placeholders: {
          done: "Number of files downloaded so far.",
          total: "Total number of files being downloaded.",
        },
      },
      "importExport.dcs.anyOwner": {
        description:
          "Option in the publisher picker for the Door43 catalog, and the picker's " +
          "own placeholder text, meaning the search should not be narrowed to one " +
          "publishing organisation. Sits in a list beside individual organisation " +
          "names.",
      },
      "importExport.dcs.anySubject": {
        description:
          "Option in the resource-category picker for the Door43 catalog, and the " +
          "picker's own placeholder text, meaning the search should not be narrowed " +
          "to one category. Sits in a list beside individual category names.",
      },
      "importExport.dcs.applyResyncCheckbox": {
        description:
          "Label of the tick box the reader must select before the re-sync " +
          "confirmation dialog will let them proceed. Written in the first person " +
          "as an acknowledgement the reader makes about the consequence.",
      },
      "importExport.dcs.applyResyncConfirmLabel": {
        description:
          "Confirming button in the footer of the re-sync confirmation dialog, " +
          "sitting beside the cancel button. Imperative verb phrase with no " +
          "ellipsis, because pressing it performs the action immediately.",
      },
      "importExport.dcs.applyResyncConfirmRemovals": {
        description:
          "Second sentence of the confirmation dialog's body text, warning that the " +
          "re-sync would take lines away and that translated work hanging off them " +
          "disappears from view. A complete sentence in the future tense, following " +
          "the sentence about repairs in the same paragraph.",
        placeholders: {
          count: "Number of source lines that would be taken away.",
        },
      },
      "importExport.dcs.applyResyncConfirmRepairs": {
        description:
          "First sentence of the confirmation dialog's body text, stating how many " +
          "source lines the re-sync would correct and how many it would add. A " +
          "complete sentence in the future tense; a second sentence about removals " +
          "follows it in the same paragraph.",
        placeholders: {
          count: "Number of existing source lines whose text would be corrected.",
          created: "Number of source lines that would be added.",
        },
      },
      "importExport.dcs.applyResyncConfirmTitle": {
        description:
          "Heading of the confirmation dialog that opens before a re-sync is " +
          "carried out. A short question asking the reader to confirm the action " +
          "named on the button they just pressed.",
      },
      "importExport.dcs.applyResyncEllipsis": {
        description:
          "Red button inside the re-sync scan notice that opens the confirmation " +
          "dialog. Imperative verb phrase; the trailing ellipsis is the convention " +
          "meaning a dialog will open rather than the action running immediately.",
      },
      "importExport.dcs.badgeAriaLabel": {
        description:
          "Accessible name, read aloud by screen readers, for the header badge that " +
          "can be clicked to jump to the settings page where the upstream link is " +
          "managed. Names the thing first and then the action the click performs.",
      },
      "importExport.dcs.catalogIntro": {
        description:
          "Introductory paragraph above the list of resources published on the " +
          "Door43 sharing service, shown while the reader is choosing something to " +
          "import. Three short statements of explanatory prose: what the list is, " +
          "what importing commits them to, and which kinds of material can be " +
          "imported so far.",
        placeholders: {
          link: "A hyperlink to the Door43 service whose visible text is the service's " +
            "own name. Do not translate the substituted value.",
        },
      },
      "importExport.dcs.catalogSearchFailed": {
        description:
          "Short error line shown in place of results when the request to the " +
          "Door43 catalog could not be completed and the service gave no reason of " +
          "its own. A statement of fact, not an instruction, and not a full " +
          "sentence.",
      },
      "importExport.dcs.checkFailed": {
        description:
          "Red error line shown when the request asking whether a newer release " +
          "exists did not complete. A complete sentence followed by a colon and the " +
          "underlying reason.",
        placeholders: {
          message: "The underlying failure reason as reported by the service or the network. " +
            "Do not translate the substituted value.",
        },
      },
      "importExport.dcs.checkForUpdates": {
        description:
          "Button in the upstream card that asks the Door43 service whether a newer " +
          "release of the linked resource exists. Imperative verb phrase; it only " +
          "looks, it does not change anything.",
      },
      "importExport.dcs.customOwnerAriaLabel": {
        description:
          "Accessible name, read aloud by screen readers, for the free-text box " +
          "where a publishing organisation can be typed instead of chosen from the " +
          "picker. A short noun phrase; the box has no visible label of its own.",
      },
      "importExport.dcs.customOwnerPlaceholder": {
        description:
          "Grey hint text inside an empty text box, below the Door43 catalog " +
          "filters, where the reader can type a publishing organisation that the " +
          "picker above does not list. The leading ellipsis continues from that " +
          "picker; the parenthesis warns that typing here wins.",
      },
      "importExport.dcs.detachButton": {
        description:
          "Destructive button at the bottom of the upstream card that permanently " +
          "breaks this project's link to the published resource. Imperative verb " +
          "phrase; it opens a confirmation dialog rather than acting at once.",
      },
      "importExport.dcs.detachConfirmCheckbox": {
        description:
          "Label of the tick box the reader must select before the detach " +
          "confirmation dialog will let them proceed. Written in the first person " +
          "as an acknowledgement the reader makes about the consequence.",
      },
      "importExport.dcs.detachConfirmDescription": {
        description:
          "Body text of the confirmation dialog for breaking the upstream link. " +
          "Three short sentences: what is lost, what is gained, and that the step " +
          "cannot be reversed from this screen.",
        placeholders: {
          repo: "Owner and repository name of the upstream resource, joined by a slash. " +
            "Do not translate the substituted value.",
        },
      },
      "importExport.dcs.detachConfirmTitle": {
        description:
          "Heading of the confirmation dialog that opens before the upstream link " +
          "is broken. A short question echoing the button the reader just pressed.",
      },
      "importExport.dcs.detachFailed": {
        description:
          "Small red line shown when breaking the upstream link did not complete " +
          "and the project is still linked. A short statement followed by a colon " +
          "and the underlying reason.",
        placeholders: {
          message: "The underlying failure reason as reported by the service or the network. " +
            "Do not translate the substituted value.",
        },
      },
      "importExport.dcs.detachHint": {
        description:
          "Small explanatory line directly beneath the detach button, describing " +
          "both consequences of pressing it. One sentence joining the loss of the " +
          "link to the gain of being able to edit the source lines by hand.",
        placeholders: {
          repo: "Owner and repository name of the upstream resource, joined by a slash. " +
            "Do not translate the substituted value.",
        },
      },
      "importExport.dcs.importAdvancesNote": {
        description:
          "Explanatory paragraph under the headline of the amber update notice, " +
          "warning what importing will do before the reader presses the button. Two " +
          "sentences: the first states the direct effect on this project, the " +
          "second the knock-on effect on projects that translate from it.",
        placeholders: {
          ref: "The newer release tag the source lines would be moved to. Do not " +
            "translate the substituted value.",
        },
      },
      "importExport.dcs.importChanges": {
        description:
          "Primary button inside the amber update notice that pulls the newer " +
          "upstream release into this project's source lines. Imperative verb " +
          "phrase; this is the action that actually writes.",
      },
      "importExport.dcs.importFailed": {
        description:
          "Red error line shown when pulling the newer upstream release did not " +
          "complete. A short statement followed by a colon and the underlying " +
          "reason.",
        placeholders: {
          message: "The underlying failure reason as reported by the service or the network. " +
            "Do not translate the substituted value.",
        },
      },
      "importExport.dcs.importRoleRequired": {
        description:
          "Line shown in place of the import button when the reader's permission " +
          "level on this project is too low to run the import. A complete sentence " +
          "naming the minimum permission level, which is a rung on this product's " +
          "permission ladder.",
      },
      "importExport.dcs.importSummary": {
        description:
          "Green confirmation shown after an upstream import finishes: a tally of " +
          "how the source lines changed, then a reminder of the effect on projects " +
          "that translate from this one. The tally is a label, a colon, and three " +
          "counted items; a full sentence follows.",
        placeholders: {
          created: "Number of source lines newly added by the import.",
          updated: "Number of existing source lines whose text changed.",
          removed: "Number of source lines that no longer exist upstream.",
        },
      },
      "importExport.dcs.languageCodeAriaLabel": {
        description:
          "Accessible name of the editable language-code field under the Door43 " +
          "language name. The code is derived from the name; the reader corrects " +
          "it here when that derivation is wrong.",
      },
      "importExport.dcs.languageFilterLabel": {
        description:
          "Visible field label above the box where the reader types the language of " +
          "the resources they want to find in the Door43 catalog. A noun naming " +
          "what the box filters on, not an instruction and not the language of the " +
          "interface.",
      },
      "importExport.dcs.languageNamePlaceholder": {
        description:
          "Placeholder in the Door43 language box. Examples are language names, " +
          "never codes. The code is derived into the box beneath and can be edited.",
      },
      "importExport.dcs.loadingCatalog": {
        description:
          "Status line beside a spinner filling the results area while the first " +
          "list of Door43 resources is being fetched. Present-tense progress " +
          "wording, shown only before any result has ever arrived.",
      },
      "importExport.dcs.noResults": {
        description:
          "First line of the empty state filling the results area when the Door43 " +
          "catalog returned nothing for the chosen filters. A complete sentence " +
          "stating the outcome; a shorter hint line follows beneath it.",
      },
      "importExport.dcs.noResultsHint": {
        description:
          "Second, smaller line of the empty state in the Door43 catalog results " +
          "area, suggesting how to get results. An imperative sentence naming the " +
          "three filters above the list.",
      },
      "importExport.dcs.notAppliedError": {
        description:
          "Reason text appended after 'Import failed:' or 'Re-sync failed:' when " +
          "the server refused some of the lines being brought in from the upstream " +
          "resource. States how many, makes clear the remainder DID save, says the " +
          "project still points at its old upstream version, and says what " +
          "repeating the action would do. It deliberately does not promise that " +
          "repeating it will succeed, and does not claim nothing was written. " +
          "Begins with the substituted number.",
        placeholders: {
          count: "How many changes were not applied. Do not translate the " +
            "substituted value.",
        },
      },
      "importExport.dcs.notYetSupportedBadge": {
        description:
          "Small badge on a greyed-out row in the Door43 catalog listing, marking a " +
          "resource this product cannot import yet. A very short adjectival phrase " +
          "that must fit inside a chip beside the resource's name.",
      },
      "importExport.dcs.ownerFilterLabel": {
        description:
          "Visible field label above the picker that narrows the Door43 catalog to " +
          "resources published by one organisation, and reused as that picker's " +
          "accessible name. A noun meaning the publishing account a resource " +
          "belongs to.",
      },
      "importExport.dcs.panelDescription": {
        description:
          "Explanatory paragraph at the top of the settings card for a project " +
          "whose source text comes from the Door43 sharing service. Two sentences: " +
          "the first states the situation, the second says what the buttons below " +
          "the paragraph let the reader do.",
      },
      "importExport.dcs.pinnedRefBadge": {
        description:
          "Small badge in a row of badges summarising the upstream link, stating " +
          "which published version the project is currently fixed to. Lower-case " +
          "and telegraphic by design; it sits beside a badge holding the repository " +
          "name.",
        placeholders: {
          ref: "The release tag or branch the project is fixed to. Do not translate the " +
            "substituted value.",
        },
      },
      "importExport.dcs.pinTooltip": {
        description:
          "Tooltip on the small badge in the workspace header that tells the reader " +
          "this project's source text is kept in step with a published resource on " +
          "the Door43 sharing service. Two sentences of explanatory prose: the " +
          "first states what is synced and from where, the second says the source " +
          "lines are owned by that link and points to where the link is managed.",
        placeholders: {
          repo: "Owner and repository name of the upstream resource, joined by a slash. " +
            "Do not translate the substituted value.",
          subject: "The upstream resource's category as published by the service, for " +
            "example an aligned Bible or a set of translation notes. Do not translate " +
            "the substituted value.",
          ref: "The release tag or branch the project is pinned to. Do not translate the " +
            "substituted value.",
          imported: "The date the resource was imported, already formatted for the reader's " +
            "language.",
        },
      },
      "importExport.dcs.repairStaleCursorError": {
        description:
          "Reason text appended after 'Re-sync failed:' when the upstream link was " +
          "altered somewhere else between the scan and the confirmation, so the " +
          "planned work was abandoned. Begins lower-case because it continues that " +
          "line; reassures the reader nothing was written and tells them what to do " +
          "next.",
      },
      "importExport.dcs.resyncButton": {
        description:
          "Secondary button in the upstream card that re-reads the already-pinned " +
          "upstream version to find source lines that were brought in incorrectly. " +
          "Imperative verb phrase; pressing it only scans, it does not change " +
          "anything yet.",
      },
      "importExport.dcs.resyncFailed": {
        description:
          "Small red line shown when a re-sync scan or its application did not " +
          "complete. A short statement followed by a colon and the underlying " +
          "reason.",
        placeholders: {
          message: "The underlying failure reason as reported by the service or the network. " +
            "Do not translate the substituted value.",
        },
      },
      "importExport.dcs.resyncHint": {
        description:
          "Small explanatory paragraph directly beneath the re-sync button. Two " +
          "sentences describing what the button does and reassuring the reader that " +
          "a confirmation step comes first.",
      },
      "importExport.dcs.resyncNoChanges": {
        description:
          "Small green line shown after a re-sync scan that found nothing to fix. A " +
          "complete sentence reporting that this project's source lines already " +
          "agree with the upstream version it is fixed to.",
      },
      "importExport.dcs.resyncNoFilesRead": {
        description:
          "Small amber line shown after a re-sync scan that found this project's " +
          "source lines listed in the upstream version it is fixed to, but could " +
          "no longer read them there. A complete sentence reporting that nothing " +
          "was compared, and why. Must not read as reassurance.",
        placeholders: {
          count: "Number of this project's source files the scan tried to read.",
        },
      },
      "importExport.dcs.resyncNoFilesResolved": {
        description:
          "Small amber line shown after a re-sync scan that could not find any of " +
          "this project's source files in the upstream version it is fixed to, so " +
          "nothing was compared. A complete sentence reporting that, the likely " +
          "reasons, and the number of files it was looking for. Must not read as " +
          "reassurance: the reader's source was never checked.",
        placeholders: {
          count: "Number of source files this project holds, none of which were found.",
        },
      },
      "importExport.dcs.resyncRemovalWarning": {
        description:
          "Warning under the re-sync scan headline, shown only when the scan would " +
          "take lines away, telling the reader that translated work hanging off " +
          "those lines disappears from view. A complete sentence in the future " +
          "tense.",
        placeholders: {
          count: "Number of source lines that would be taken away.",
        },
      },
      "importExport.dcs.resyncRepaired": {
        description:
          "Small green line shown after a re-sync has been carried out, reporting " +
          "how many source lines were corrected. A complete sentence in the past " +
          "tense.",
        placeholders: {
          count: "Number of source lines that were corrected.",
        },
      },
      "importExport.dcs.resyncScanSummary": {
        description:
          "Bold headline of the amber notice reporting what a re-sync scan found, " +
          "before anything is applied. A label, a colon, and three counted items " +
          "describing the work that would be done.",
        placeholders: {
          repair: "Number of existing source lines whose text would be corrected.",
          created: "Number of source lines that would be added.",
          removed: "Number of source lines that would be taken away.",
        },
      },
      "importExport.dcs.settingsBlocked": {
        description:
          "Reason text appended after 'Detach failed:' when the server refused the " +
          "change outright. Begins lower-case because it continues that line; a " +
          "single word with the server's own explanation in parentheses.",
        placeholders: {
          reason: "The server's short machine-readable explanation for refusing. Do not " +
            "translate the substituted value.",
        },
      },
      "importExport.dcs.settingsConflict": {
        description:
          "Reason text appended after 'Detach failed:' when someone else changed " +
          "this project's settings at the same time, so the change was not saved. " +
          "Begins lower-case because it continues that line, and ends with an " +
          "instruction to retry.",
      },
      "importExport.dcs.stageFilterLabel": {
        description:
          "Visible field label above the picker that chooses how finished the " +
          "resources in the Door43 catalog listing must be, and reused as that " +
          "picker's accessible name. A noun meaning the point a resource has " +
          "reached in its publishing cycle.",
      },
      "importExport.dcs.stageLatest": {
        description:
          "Option in the publishing-stage picker for the Door43 catalog: show the " +
          "newest state of each resource, including work not yet released. The " +
          "parenthesised word is the standard version-control term for the newest " +
          "state and is not translated.",
      },
      "importExport.dcs.stagePreprod": {
        description:
          "Option in the publishing-stage picker for the Door43 catalog: show " +
          "resources their publisher has prepared but not yet formally released. " +
          "Sits between the released and the unreviewed-latest options in the same " +
          "list.",
      },
      "importExport.dcs.stageProd": {
        description:
          "Option in the publishing-stage picker for the Door43 catalog: show only " +
          "resources their publisher has formally released for use. The default " +
          "choice. The parenthesised word is the short technical name the service " +
          "itself uses for this stage.",
      },
      "importExport.dcs.subjectFilterLabel": {
        description:
          "Visible field label above the picker that narrows the Door43 catalog to " +
          "one kind of resource, and reused as that picker's accessible name. A " +
          "noun meaning the category of material, such as a Bible or a set of " +
          "translation notes.",
      },
      "importExport.dcs.syncTokenError": {
        description:
          "Reason text appended after 'Import failed:' or 'Re-sync failed:' when " +
          "the permission needed to read this project's lines could not be " +
          "obtained. A complete sentence; 'token' here is the short-lived " +
          "credential the app requests before reading.",
      },
      "importExport.dcs.trackingHead": {
        description:
          "Small badge in the row summarising the upstream link, stating that the " +
          "project follows the newest state of the upstream resource rather than a " +
          "formal release. Lower-case and telegraphic; the capitalised word is the " +
          "standard version-control term for that newest state and is not " +
          "translated.",
      },
      "importExport.dcs.trackingRelease": {
        description:
          "Small badge in the row summarising the upstream link, stating that the " +
          "project follows formal published releases rather than day-to-day " +
          "upstream work. Lower-case and telegraphic; the alternative badge in the " +
          "same position says the project follows the newest state instead.",
      },
      "importExport.dcs.unsupportedResourceTooltip": {
        description:
          "Tooltip on a greyed-out row in the Door43 catalog listing, explaining " +
          "why that resource cannot be chosen. A statement of a current product " +
          "limitation; the parenthesis cites the internal work item and its code is " +
          "not translated.",
      },
      "importExport.dcs.updateAvailable": {
        description:
          "Bold headline of the amber notice shown after the check finds a newer " +
          "release: which version the project is on, which one is available, and " +
          "how many files differ between them. A telegraphic summary line, not a " +
          "sentence; the arrow shows the move from the old version to the new one.",
        placeholders: {
          oldRef: "The release tag the project is currently fixed to. Do not translate the " +
            "substituted value.",
          newRef: "The newer release tag available upstream. Do not translate the " +
            "substituted value.",
          count: "Number of files that differ between the two releases.",
        },
      },
      "importExport.dcs.upToDateWith": {
        description:
          "Green confirmation line shown after the check finds no newer release. A " +
          "complete sentence reporting that the project already holds the newest " +
          "published version.",
        placeholders: {
          ref: "The newest published release tag, which the project already matches. Do " +
            "not translate the substituted value.",
        },
      },
      "importExport.linked.acceptAllButton": {
        description:
          "Button in the bar that appears once rows are ticked, confirming every " +
          "ticked translation should stand unchanged against the new source text. " +
          "Imperative verb phrase with the number of ticked rows in parentheses.",
        placeholders: {
          count: "Number of rows currently ticked.",
        },
      },
      "importExport.linked.acceptButton": {
        description:
          "Button on one row of the upstream-changes list, confirming that the " +
          "existing translation should stand unchanged against the new source text. " +
          "Imperative verb phrase; it clears the row without opening the editor.",
      },
      "importExport.linked.awaitingTranslationBadge": {
        description:
          "Badge on a row of the upstream-changes list, marking a line that has " +
          "changed but has no translation here yet, so there is nothing to accept. " +
          "Lower-case and telegraphic; it must fit inside a chip beside the line's " +
          "identifier.",
      },
      "importExport.linked.checking": {
        description:
          "Status line beside a spinner filling the upstream-changes card while the " +
          "app works out which lines need review. Present-tense progress wording, " +
          "shown only before any result has arrived.",
      },
      "importExport.linked.flaggedCount": {
        description:
          "Small badge beside the upstream-changes heading, counting how many lines " +
          "are waiting to be reviewed. Telegraphic label, not a sentence, and it " +
          "must stay short enough to fit in a chip.",
        placeholders: {
          count: "Number of lines waiting to be reviewed.",
        },
      },
      "importExport.linked.loadError": {
        description:
          "Message filling the upstream-changes card when the list of lines needing " +
          "review could not be fetched. A complete sentence implying the problem " +
          "may be temporary; a retry link follows it on the same line.",
      },
      "importExport.linked.nothingFlagged": {
        description:
          "Message filling the upstream-changes card when no line needs review. A " +
          "reassuring complete sentence: the short verdict, then the reason for it.",
      },
      "importExport.linked.removedUpstreamBadge": {
        description:
          "Red badge on a row of the upstream-changes list, marking a line that no " +
          "longer exists in the source this project follows. Lower-case and " +
          "telegraphic; it must fit inside a chip beside the line's identifier.",
      },
      "importExport.linked.repinRoleRequired": {
        description:
          "Small line at the top of the upstream-changes card, shown when the " +
          "reader's permission level is too low to act on the listed lines. One " +
          "sentence naming two different minimum permission levels, which are rungs " +
          "on this product's permission ladder, for the single and the many-at-once " +
          "actions.",
      },
      "importExport.linked.selectForBulkAriaLabel": {
        description:
          "Accessible name, read aloud by screen readers, for the tick box on one " +
          "row of the upstream-changes list. Imperative phrase naming which line " +
          "the tick box belongs to and what ticking it prepares: accepting several " +
          "translations unchanged in one go.",
        placeholders: {
          cell: "The identifier of the line the tick box belongs to, such as a scripture " +
            "reference. Do not translate the substituted value.",
        },
      },
      "importExport.linked.skippedRetranslatedBadge": {
        description:
          "Badge that appears on a row after an accept attempt was deliberately not " +
          "carried out, because someone had already retranslated that line in the " +
          "meantime. Lower-case and telegraphic: the outcome, then the reason.",
      },
      "importExport.linked.syncBatchHeading": {
        description:
          "Heading of a collapsible group in the upstream-changes list. Lines are " +
          "grouped by the moment their upstream update arrived, so this names the " +
          "group by that moment. A short label, not a sentence.",
        placeholders: {
          date: "The date and time the group of upstream updates arrived, already " +
            "formatted for the reader's language.",
        },
      },
      "importExport.linked.syncTokenError": {
        description:
          "Reason shown in the red error line at the top of the upstream-changes " +
          "card when the permission needed to read this project's lines was not " +
          "granted, so an accept could not be carried out. A lower-case fragment, " +
          "not a sentence; 'token' here is the short-lived credential the app " +
          "requests before reading.",
      },
      "importExport.linked.tombstonedLine": {
        description:
          "Body text of a row in the upstream-changes list, shown in place of a " +
          "before-and-after comparison when the source line no longer exists. A " +
          "complete sentence; a second sentence about the kept translation may " +
          "follow it.",
      },
      "importExport.linked.tombstonedTranslationKept": {
        description:
          "Sentence following the notice that a line was removed from the source, " +
          "reassuring the reader that the work done here has not been thrown away. " +
          "Ends with a colon introducing the quoted text.",
        placeholders: {
          translation: "The existing translation of the removed line, shown in italics between " +
            "quotation marks. Do not translate the substituted value.",
        },
      },
      "importExport.columnMapping.castColumnLabel": {
        description:
          "Label of the dropdown on the column-mapping screen where the user says " +
          "which column names the person or character speaking each row. Field " +
          "label for a control; the slash offers two words for the same thing, so " +
          "keep both senses.",
      },
      "importExport.columnMapping.columnFallbackName": {
        description:
          "Stand-in name for a spreadsheet column that has no heading of its own, " +
          "used both in the column dropdowns and above the sample data table on the " +
          "column-mapping screen. The noun for a spreadsheet column plus its " +
          "position, counting from one.",
        placeholders: {
          index: "Position of the column in the sheet, counting from one.",
        },
      },
      "importExport.columnMapping.createModeHint": {
        description:
          "Instruction under the column-mapping heading when a spreadsheet is being " +
          "imported as a new file. Asks the user to say what each column holds, " +
          "then reassures them that only one choice is compulsory. The quoted " +
          "phrase must match the translation of the 'Source text' field label on " +
          "the same screen, since it names that field.",
      },
      "importExport.columnMapping.endColumnLabel": {
        description:
          "Label of the dropdown on the column-mapping screen where the user says " +
          "which column holds the time at which each row finishes in the " +
          "accompanying recording. Field label for a control, paired with the " +
          "start-time label above it.",
      },
      "importExport.columnMapping.firstRowIsHeader": {
        description:
          "Label of the tick box on the column-mapping screen that says the " +
          "spreadsheet's first row holds column names rather than real data, so it " +
          "should be used to name the columns instead of being imported. Statement " +
          "in the third person, not an instruction.",
      },
      "importExport.columnMapping.ignoreOption": {
        description:
          "First entry in every column dropdown on the column-mapping screen, " +
          "meaning that no column is assigned to this kind of data and nothing will " +
          "be read for it. A single verb framed by dashes to mark it as a special " +
          "choice rather than a column name; keep the dashes.",
      },
      "importExport.columnMapping.labelColumnLabel": {
        description:
          "Label of the dropdown on the column-mapping screen where the user says " +
          "which column identifies each line, either as a free label or as a formal " +
          "reference such as a book, chapter and verse. Field label for a control; " +
          "the slash offers two words for the same thing, so keep both senses.",
      },
      "importExport.columnMapping.mapColumns": {
        description:
          "Serves two places on the same screen with identical text: the heading of " +
          "the step where the user says what each spreadsheet column contains, and " +
          "the primary button in that step's footer which accepts those choices and " +
          "moves on. Imperative verb plus noun, and it must work as both a step " +
          "title and a button.",
      },
      "importExport.columnMapping.previewRowsHeading": {
        description:
          "Small heading above the sample table on the column-mapping screen, which " +
          "shows a handful of real rows so the user can check their choices against " +
          "actual content. A noun naming the sample, then a parenthesis saying how " +
          "many rows are shown and that the heading row is not among them.",
        placeholders: {
          count: "Number of sample rows shown, excluding any heading row.",
        },
      },
      "importExport.columnMapping.sourceColumnLabel": {
        description:
          "Label of the required dropdown on the column-mapping screen where the " +
          "user says which column holds the text to be translated. Field label for " +
          "a control, marked with an asterisk as compulsory. 'Source' here means " +
          "the original wording the translation is made from.",
      },
      "importExport.columnMapping.startColumnLabel": {
        description:
          "Label of the dropdown on the column-mapping screen where the user says " +
          "which column holds the time at which each row begins in the accompanying " +
          "recording. Field label for a control.",
      },
      "importExport.columnMapping.tableStartLabel": {
        description:
          "Label of the first dropdown on the column-mapping screen, where the user " +
          "says which row of the spreadsheet its table begins on, for a sheet with a " +
          "title above the column names. The choices read \"Row 1\", \"Row 2\" and so " +
          "on, so the label and the choice are read together.",
      },
      "importExport.columnMapping.targetColumnLabel": {
        description:
          "Label of the dropdown on the column-mapping screen where the user says " +
          "which column holds the translated text. Field label for a control; " +
          "compulsory when the spreadsheet is filling in translations for existing " +
          "lines, optional otherwise. 'Target' here means the language being " +
          "translated into.",
      },
      "importExport.columnMapping.targetModeHint": {
        description:
          "Instruction under the column-mapping heading when the spreadsheet is " +
          "being used to fill in translations for lines that already exist. First " +
          "sentence names the one required choice. The rest explains the optional " +
          "columns: a reference column pairs rows with lines by reference; start and " +
          "end timestamp columns pair them by when they play; a source text column " +
          "pairs them by the original text each row was translated from; with none " +
          "of these, rows are paired top to bottom by position.",
      },
      "importExport.columnMapping.typeColumnLabel": {
        description:
          "Label of the dropdown on the column-mapping screen where the user says " +
          "which column tells the importer what kind of unit each row is — a " +
          "heading, a verse, a spoken cue, and so on. Field label for a control.",
      },
      "importExport.errors.failedToParseFile": {
        description:
          "Last-resort error shown when reading a chosen file threw a failure that " +
          "carried no message of its own. Appears in red under the file picker on " +
          "several import panels. Short statement, no closing full stop, and it " +
          "must stay generic because it covers any unexpected reading failure.",
      },
      "importExport.fileTarget.acceptedFormats": {
        description:
          "Caption in small grey text under the drag-and-drop area of the panel " +
          "that fills in the open file's translations, listing the file kinds it " +
          "accepts, named by their usual file endings. Only the conjunction joining " +
          "the format names is translated; the format names themselves stay as they are.",
      },
      "importExport.fileTarget.backToColumnMapping": {
        description:
          "Screen-reader label for the back arrow in the title of the dialog that " +
          "fills in the open file's translations from a spreadsheet. Shown on the " +
          "review screen; it returns to the step where the user picks which " +
          "spreadsheet column holds the translations. Short imperative phrase, no " +
          "closing full stop.",
      },
      "importExport.fileTarget.backToSheetList": {
        description:
          "Screen-reader label for the back arrow in the title of the dialog that " +
          "fills in the open file's translations, shown on the column-picking " +
          "step of a workbook with several sheets. It returns to the list of " +
          "sheets to choose from. Short imperative phrase, no closing full stop.",
      },
      "importExport.fileTarget.description": {
        description:
          "Three short reassuring sentences under the heading of the panel that " +
          "fills in the open file's translations. They state where the translations " +
          "come from, promise that the original text is left untouched, and promise " +
          "a review step before anything is written. 'Target column' is where " +
          "translations live beside the original text.",
      },
      "importExport.fileTarget.dropZoneHint": {
        description:
          "Invitation inside the dashed drag-and-drop area on the panel that fills " +
          "in the open file's translations. Deliberately unfinished: the sentence " +
          "continues into the 'Choose file' button rendered directly beneath it, so " +
          "keep the trailing 'or' (or its equivalent) leading into that button.",
      },
      "importExport.fileTarget.laneLabel": {
        description:
          "Label above the language picker on the panel that fills in the open " +
          "file's translations. The picker chooses which of the project's target " +
          "languages the uploaded translations are written into, and it only " +
          "appears when the project has more than one. Short noun phrase, no " +
          "closing full stop.",
        maxLength: 32,
      },
      "importExport.fileTarget.laneHint": {
        description:
          "Small grey note under that language picker, in two short sentences: the " +
          "first states that the uploaded translations go into the chosen " +
          "language, the second warns that choosing a different one also switches " +
          "the language shown in the editor behind the dialog. Keep both " +
          "sentences — the second is the only warning the user gets.",
      },
      "importExport.fileTarget.laneLoading": {
        description:
          "Replaces the note under the language picker while the newly chosen " +
          "language is still loading, during which the file picker is disabled. " +
          "Reassurance that the wait is short, not an error. Keep the trailing " +
          "ellipsis on the first clause.",
      },
      "importExport.fileTarget.noCuesInSubtitle": {
        description:
          "Error shown in red under the drop area when a subtitle file was read " +
          "successfully but contained no timed caption blocks, so there is nothing " +
          "to fill in. Single short statement of fact. 'Cues' are the individual " +
          "timed caption blocks of a subtitle file.",
      },
      "importExport.fileTarget.noCuesInVtt": {
        description:
          "Error shown in red under the drop area when a WebVTT subtitle file was " +
          "read successfully but contained no cues, so there is nothing to fill in. " +
          "Single short statement of fact. 'VTT' is the file extension and stays " +
          "untranslated.",
      },
      "importExport.fileTarget.noVersesInUsfm": {
        description:
          "Error shown in red under the drop area when a scripture markup file was " +
          "read successfully but contained no verses, so there is nothing to fill " +
          "in. Single short statement of fact.",
      },
      "importExport.fileTarget.versesNeedReferences": {
        description:
          "Error shown in red under the drop area when a document (a text or Word " +
          "file, for example) is chosen as the translation of a file whose lines " +
          "are all verses. The first sentence is about the OPEN file, the one being " +
          "filled: verses are matched by their reference (book, chapter and verse), " +
          "which such a document doesn't carry. The second names the two kinds of " +
          "file that do. 'USFM' is a scripture format name; keep it as it is.",
      },
      "importExport.fileTarget.title": {
        description:
          "Heading of the panel that fills in the translations of the file the user " +
          "currently has open, from an uploaded file. Names the destination file in " +
          "quotation marks so the user cannot mistake which file will be changed. " +
          "Imperative phrase; keep the quotation marks around the file name.",
        placeholders: {
          fileName: "Display name of the file being filled in — do not translate the " +
            "substituted value.",
        },
      },
      "importExport.fileTarget.unsupportedFileType": {
        description:
          "Error shown in red under the drop area when the chosen file is of a kind " +
          "this panel cannot read. A short statement followed by an imperative " +
          "sentence naming the most common kinds it can read, then pointing to the " +
          "full list of file types printed above, inside the drop area. 'Word' is " +
          "the word processor and 'USFM' a scripture format name; keep both as they are.",
      },
      "importExport.paired.applyingTargets": {
        description:
          "Reassurance line under the 'Importing…' heading while paired rows are " +
          "being saved, naming what is happening: the translations from the upload " +
          "are being written onto the project's existing lines.",
      },
      "importExport.paired.description": {
        description:
          "Explanatory sentences under the paired-import heading. The first states " +
          "what the uploaded file must look like: every row holds the original text " +
          "and its translation. The second explains that rows are paired with the " +
          "project's existing lines using the standard reference that identifies a " +
          "passage, such as a book, chapter and verse.",
      },
      "importExport.paired.title": {
        description:
          "Heading of the import panel for a spreadsheet in which every row carries " +
          "both the original text and its translation. Short noun phrase naming " +
          "what is being imported; 'source' is the original text and 'target' is " +
          "the translation of it.",
      },
      "importExport.preview.aiAssistedStructure": {
        description:
          "Bold label at the top of a notice on the preview screen, shown when the " +
          "shape of an unrecognised file had to be worked out automatically rather " +
          "than read from a known format. Short noun phrase naming what the notice " +
          "is about.",
      },
      "importExport.preview.commitFailed": {
        description:
          "Red alert above the buttons on the preview screen when committing the " +
          "import failed. A short statement followed by the underlying technical " +
          "reason. Both buttons stay available so the user can try again or back " +
          "out.",
        placeholders: {
          error: "Raw underlying failure message, often English and technical — do not " +
            "translate the substituted value.",
        },
      },
      "importExport.preview.confidencePercent": {
        description:
          "Grey figure inside the automatic-structure notice on the preview screen, " +
          "saying how sure the automatic analysis is about the shape it proposed. A " +
          "whole-number percentage followed by the noun for certainty; no verb.",
        placeholders: {
          percent: "Whole number from 0 to 100 giving how certain the automatic analysis is.",
        },
      },
      "importExport.preview.confirmImport": {
        description:
          "Primary button in the footer of the preview screen that commits the " +
          "previewed lines into the project and starts the upload. Imperative verb " +
          "plus noun; it is the point of no return, so it should read as decisive.",
      },
      "importExport.reimport.title": {
        description:
          "Dialog title while re-importing one file chosen from the sidebar. Names the file being updated.",
        placeholders: {
          name: "The file's current name in the project. Do not translate.",
        },
      },
      "importExport.reimport.oneFile": {
        description:
          "Error shown when the re-import dialog is given more than one file. One short sentence.",
      },
      "importExport.reimport.oneDocument": {
        description:
          "Error shown when the chosen upload is a multi-book project or otherwise not a single document.",
      },
      "importExport.reimport.mediaCannotReplace": {
        description:
          "Shown on a file's Re-import when the chosen upload is an audio or video file, which cannot update a document in place. A button to import it as a new file follows.",
        placeholders: {
          fileName: "The chosen audio or video file's name. Do not translate.",
          name: "The name of the file being re-imported. Do not translate.",
        },
      },
      "importExport.reimport.importMediaAsNew": {
        description:
          "Button under the message that a recording or film can't replace a file: imports the chosen audio or video as a new file, through the ordinary import.",
      },
      "importExport.reimport.update": {
        description:
          "Primary button after the preview. Writes the new source into the file that was chosen in the sidebar.",
        maxLength: 28,
      },
      "importExport.reimport.updatedCopy": {
        description:
          "Button that leaves the current file alone and creates a copy with the new source and the kept translations.",
        maxLength: 28,
      },
      "importExport.reimport.blankCopy": {
        description:
          "Button that imports the uploaded file as a new file with empty translations.",
        maxLength: 28,
      },
      "importExport.reimport.nameUpdated": {
        description:
          "Word placed in parentheses after a copied file's name when that name is already in the project. Lowercase noun.",
        maxLength: 16,
      },
      "importExport.reimport.nameBlank": {
        description:
          "Word placed in parentheses after a blank copy's name when that name is already in the project. Lowercase adjective.",
        maxLength: 16,
      },
      "importExport.reimport.hint": {
        description:
          "One sentence under the three re-import buttons explaining that existing translations stay and changed lines need review.",
      },
      "importExport.reimport.added": {
        description:
          "Count shown above the re-import choices: how many cells in the uploaded document are not already in the file. Shown next to the updated count.",
        placeholders: {
          count: "Number of new cells; also selects the plural form.",
        },
      },
      "importExport.reimport.updated": {
        description:
          "Heading inside the re-import Analysis window for cells whose source text changed. The list of those cells follows it.",
        placeholders: {
          count: "Number of cells whose source text changed; also selects the plural form.",
        },
      },
      "importExport.reimport.missing": {
        description:
          "Heading inside the re-import Analysis window for cells that are in the file now and are not in the uploaded document. The list of those cells follows it. Shown only when there is at least one.",
        placeholders: {
          count: "Number of cells the uploaded document no longer has; also selects the plural form.",
        },
      },
      "importExport.reimport.updateHidesMissing": {
        description:
          "One line under the three re-import buttons, shown only when the uploaded document no longer has some cells. Says what the primary button does with them; the two copy buttons do not hide anything. 'Update this file' must match the importExport.reimport.update button label.",
        placeholders: {
          count: "Number of cells the uploaded document no longer has; also selects the plural form.",
        },
      },
      "importExport.reimport.analysis": {
        description:
          "Title of the box above the re-import buttons that lists cells the uploaded file would add or change.",
        maxLength: 24,
      },
      "importExport.reimport.noChanges": {
        description:
          "Shown in the re-import Analysis window when the uploaded file matches the original cell for cell.",
      },
      "importExport.reimport.more": {
        description:
          "Line under a truncated list in the re-import Analysis window, saying how many further cells are not shown.",
        placeholders: {
          count: "Number of cells left off the list; also selects the plural form.",
        },
      },
      "importExport.preview.epubChaptersTitle": {
        description:
          "Heading above the selectable EPUB spine members in import preview. " +
          "The list can include chapters as well as navigation, cover, and notes pages.",
      },
      "importExport.preview.epubRoleChapter": {
        description: "Short EPUB spine-member classification for a normal book chapter.",
      },
      "importExport.preview.epubRoleNavigation": {
        description: "Short EPUB spine-member classification for the table of contents.",
      },
      "importExport.preview.epubRoleCover": {
        description: "Short EPUB spine-member classification for a cover page.",
      },
      "importExport.preview.epubRoleNotes": {
        description: "Short EPUB spine-member classification for notes or end matter.",
      },
      "importExport.preview.epubRoleEmpty": {
        description: "Short EPUB spine-member classification for a member with no importable text.",
      },
      "importExport.preview.includeEpubMember": {
        description:
          "Accessible label for the checkbox that includes one EPUB spine member in the import.",
        placeholders: {
          title: "Title of the EPUB spine member; preserve it verbatim.",
        },
      },
      "importExport.preview.headerSummary": {
        description:
          "Heading of the screen that shows what an import will produce, before the " +
          "user commits to it. Frames two already-counted phrases: how many " +
          "individual translatable lines were found, and how many files they came " +
          "from. The word before the dash is a noun naming the screen, and the word " +
          "between the two figures relates them, in the sense of 'spread over'.",
        placeholders: {
          cells: "Already-rendered phrase counting the translatable lines found, for " +
            "example '124 cells' — place it, do not re-count it.",
          files: "Already-rendered phrase counting the files involved, for example '2 " +
            "files' — place it, do not re-count it.",
        },
      },
      "importExport.preview.instructions": {
        description:
          "Instruction under the preview heading, telling the user to check the " +
          "listed lines and then press the confirm button. The word standing for " +
          "the button should match the wording used on the 'Confirm import' button " +
          "itself so the two read as the same action.",
      },
      "importExport.preview.needsCarefulReview": {
        description:
          "Red badge inside the automatic-structure notice on the preview screen, " +
          "shown when the automatic analysis was not very sure of itself and the " +
          "user should check the result closely before importing. Short warning " +
          "phrase in the third person.",
      },
      "importExport.preview.recipeNote": {
        description:
          "Final line of the automatic-structure notice on the preview screen. The " +
          "word before the colon labels the named set of rules chosen for reading " +
          "the file. The sentence after it promises that the uploaded file is " +
          "stored untouched, but warns that exporting the translation back into the " +
          "same shape has not been proven to work yet.",
        placeholders: {
          name: "Name of the chosen set of reading rules, as generated by the analysis — " +
            "do not translate the substituted value.",
        },
      },
      "importExport.preview.reviewBeforeImporting": {
        description:
          "Bold label at the top of a notice on the preview screen that lists " +
          "warnings raised while the file was read, next to a badge counting them. " +
          "Short imperative instruction telling the user to read the list before " +
          "committing.",
      },
      // ── USFM structure findings (AQU-1731) ────────────────────────────
      // One bullet per finding in the import preview, each preceded by the
      // Scripture reference it came from (rendered as separate monospace
      // chrome, so the sentence itself must not repeat the ref).
      "importExport.usfmStructure.more": {
        description:
          "Last bullet of the import-preview structure list when more problems were found than the list shows, counting the ones left out.",
        placeholders: { count: "How many findings are not listed." },
      },
      "importExport.usfmStructure.chapterDuplicate": {
        description:
          "Import-preview bullet: the file declares the same chapter number twice.",
      },
      "importExport.usfmStructure.chapterMissing": {
        description:
          "Import-preview bullet: the chapter numbering skips this chapter.",
      },
      "importExport.usfmStructure.chapterOutOfOrder": {
        description:
          "Import-preview bullet: a chapter marker goes backwards relative to the chapter before it.",
        placeholders: { detail: "The offending marker token or number copied from the file (for example \\f, or 3 follows 5). Raw file content — interpolate it, never translate it." },
      },
      "importExport.usfmStructure.chapterInvalid": {
        description:
          "Import-preview bullet: a chapter marker is followed by something that is not a number.",
        placeholders: { detail: "The offending marker token or number copied from the file (for example \\f, or 3 follows 5). Raw file content — interpolate it, never translate it." },
      },
      "importExport.usfmStructure.verseDuplicate": {
        description:
          "Import-preview bullet: the chapter declares the same verse number twice.",
        placeholders: { detail: "The offending marker token or number copied from the file (for example \\f, or 3 follows 5). Raw file content — interpolate it, never translate it." },
      },
      "importExport.usfmStructure.verseMissing": {
        description:
          "Import-preview bullet: the verse numbering inside this chapter skips this verse.",
      },
      "importExport.usfmStructure.verseOutOfOrder": {
        description:
          "Import-preview bullet: a verse marker goes backwards relative to the verse before it.",
        placeholders: { detail: "The offending marker token or number copied from the file (for example \\f, or 3 follows 5). Raw file content — interpolate it, never translate it." },
      },
      "importExport.usfmStructure.verseInvalid": {
        description:
          "Import-preview bullet: a verse marker is followed by something that is not a number.",
        placeholders: { detail: "The offending marker token or number copied from the file (for example \\f, or 3 follows 5). Raw file content — interpolate it, never translate it." },
      },
      "importExport.usfmStructure.verseOutsideChapter": {
        description:
          "Import-preview bullet: a verse marker appears before any chapter marker, so it has no chapter.",
        placeholders: { detail: "The offending marker token or number copied from the file (for example \\f, or 3 follows 5). Raw file content — interpolate it, never translate it." },
      },
      "importExport.usfmStructure.markerUnknown": {
        description:
          "Import-preview bullet: a backslash marker the USFM taxonomy does not model (custom z-namespace markers and milestones are tolerated and never reported here).",
        placeholders: { detail: "The offending marker token or number copied from the file (for example \\f, or 3 follows 5). Raw file content — interpolate it, never translate it." },
      },
      "importExport.usfmStructure.markerUnclosed": {
        description:
          "Import-preview bullet: a paired marker such as a footnote was opened and the block ended before its closing marker.",
        placeholders: { detail: "The offending marker token or number copied from the file (for example \\f, or 3 follows 5). Raw file content — interpolate it, never translate it." },
      },
      "importExport.usfmStructure.markerUnopened": {
        description:
          "Import-preview bullet: a closing marker appears with no matching opening marker.",
        placeholders: { detail: "The offending marker token or number copied from the file (for example \\f, or 3 follows 5). Raw file content — interpolate it, never translate it." },
      },
      "importExport.usfmStructure.markerLevelMixed": {
        description:
          "Import-preview bullet: the file uses both the plain and the numbered form of one marker family, which Paratext flags as inconsistent.",
        placeholders: { detail: "The offending marker token or number copied from the file (for example \\f, or 3 follows 5). Raw file content — interpolate it, never translate it." },
      },
      "importExport.usfmStructure.markerAfterChapter": {
        description:
          "Import-preview bullet: an identification or introduction marker appears after the first chapter, where it is out of position.",
        placeholders: { detail: "The offending marker token or number copied from the file (for example \\f, or 3 follows 5). Raw file content — interpolate it, never translate it." },
      },
      "importExport.preview.structuralContentAriaLabel": {
        description:
          "Screen-reader name for the placeholder dash shown instead of a reference " +
          "on preview rows that hold structure rather than translatable prose, such " +
          "as a heading or a layout marker. Short noun phrase; sighted users see " +
          "only the dash.",
      },
      "importExport.proposals.explainer": {
        description:
          "AQU-1673: one-line statement under the import review list in PROPOSAL " +
          "mode, saying the rows will be staged for approval and that nothing is " +
          "written until someone approves. This is the only thing distinguishing " +
          "the two modes at the point of no return, so it must stay explicit that " +
          "the file does not change yet.",
      },
      "importExport.proposals.directExplainer": {
        description:
          "AQU-1673: the same line in the ordinary COMMITTING mode, saying the " +
          "translations go straight into the file as committed text. Paired with " +
          "importExport.proposals.explainer — keep the contrast between them clear.",
      },
      "importExport.proposals.notStaged": {
        description:
          "AQU-1673: error shown when the server answered the staging request but " +
          "not with a reviewable plan, so the proposals are not in anyone's queue. " +
          "Must state that nothing was written, because the user has just been " +
          "through a full review screen and would otherwise assume it landed.",
        placeholders: {
          status: "Raw server status word for the plan (e.g. 'stale', 'expired') — not translated, shown verbatim.",
        },
      },
      "importExport.proposals.tooMany": {
        description:
          "AQU-1673: refusal shown when an import would stage more proposals than " +
          "the approval page can render, so the reviewer would be approving rows " +
          "they were never shown. Must read as a limit on what is REVIEWABLE, not " +
          "as a file-size or performance error, and should point at narrowing the " +
          "selection.",
        placeholders: {
          count: "How many proposals the import would have staged.",
          max: "The most proposals one review can show.",
        },
      },
      "importExport.proposals.nothingToStage": {
        description:
          "AQU-1673: shown in place of a success when every row the user ticked " +
          "already matches the cell's current translation, so there was nothing to " +
          "propose and no changeset was created.",
      },
      "importExport.proposals.staged": {
        description:
          "AQU-1673: success notification after an import was staged as proposals. " +
          "Says how many proposals are now waiting for review — deliberately NOT " +
          "phrased as cells imported or written, because nothing has been applied " +
          "to the file yet.",
        placeholders: {
          count: "Number of proposals staged for review; also selects the plural form.",
        },
      },
      "importExport.proposals.skippedUnchanged": {
        description:
          "AQU-1673: supporting line under the staged-proposals notification, " +
          "reporting how many rows were dropped because their text already matched " +
          "the cell's current translation. Omitted entirely when none were.",
        placeholders: {
          count: "Number of rows skipped as no-ops; also selects the plural form.",
        },
      },
      "importExport.review.stageProposalCount": {
        description:
          "AQU-1673: the confirm button on the import review screen in PROPOSAL " +
          "mode, naming how many ticked cells will be staged for review. Sibling " +
          "of importExport.review.importCellCount (the committing mode's button) — " +
          "use a verb meaning 'propose' or 'suggest', never one meaning 'import' " +
          "or 'save', since this button writes nothing.",
        placeholders: {
          count: "Number of ticked cells that will be staged as proposals; also selects the plural form.",
        },
      },
      "importExport.review.alreadyThereCount": {
        description:
          "Figure in the summary strip under the 'Review matches' heading: how many " +
          "incoming rows carry exactly the text their line already holds, so there " +
          "is nothing to import for them. Count plus a short phrase meaning 'present " +
          "already'; sits beside sibling fragments, so keep it short.",
        placeholders: {
          count: "Number of incoming rows whose text the matched line already holds.",
        },
      },
      "importExport.review.brokenTimecodeCount": {
        description:
          "Amber figure in the summary strip under the 'Review matches' heading: how " +
          "many cues in the uploaded subtitle file have a timecode that ends before " +
          "it starts, so they could not be placed on any line. Count plus noun " +
          "phrase, no verb.",
        placeholders: {
          count: "Number of uploaded cues whose timecode runs backwards.",
        },
      },
      "importExport.review.conflictCount": {
        description:
          "Amber-coloured figure in the summary strip under the 'Review matches' " +
          "heading: how many of the pairings would overwrite a translation that " +
          "already exists. A count plus the noun for a clash; no verb, since it " +
          "sits beside sibling fragments.",
        placeholders: {
          count: "Number of pairings that would overwrite existing translated text.",
        },
      },
      "importExport.review.deselectAll": {
        description:
          "Small text button under the match-review list that clears every tick at " +
          "once. It swaps places with the 'Select all' button depending on whether " +
          "everything is already ticked, so the two should read as a matched pair " +
          "of opposite imperative commands.",
      },
      "importExport.review.frameRateAdjusted": {
        description:
          "Grey note above the match-review list: the uploaded subtitle file was made " +
          "at a different video frame rate than the open file, so its timings were " +
          "rescaled before pairing. The number is how many more lines lined up as a " +
          "result. Keep it short.",
        placeholders: {
          count: "How many more lines lined up after the adjustment.",
        },
      },
      "importExport.review.importCellCount": {
        description:
          "Primary button in the footer of the match-review step, which saves the " +
          "ticked translations into the project. Imperative verb followed by how " +
          "many lines will be written, so the user can confirm the scale before " +
          "committing.",
        placeholders: {
          count: "Number of ticked lines that will be written into the project.",
        },
      },
      "importExport.review.elsewhere": {
        description:
          "Amber note above the match-review list when almost none of the uploaded " +
          "file's verses belong to the open file — it is for another book or chapter. " +
          "Names both sides so the user sees at once they picked the wrong file or " +
          "opened the wrong one. One sentence.",
        placeholders: {
          incoming: "The books and chapters the uploaded file covers, already formatted, " +
            "such as 'Exodus 1' or 'Genesis 1–50' (English book names).",
          file: "The books and chapters the open file covers, formatted the same way, " +
            "such as 'Genesis 1'.",
        },
      },
      "importExport.review.elsewhereNoReferences": {
        description:
          "Amber note above the match-review list when the uploaded file's rows carry " +
          "verse references but the open file's lines carry none, so nothing could be " +
          "matched by reference. One sentence.",
        placeholders: {
          incoming: "The books and chapters the uploaded file covers, already formatted, " +
            "such as 'Exodus 1' (English book names).",
        },
      },
      "importExport.review.looseFitWarning": {
        description:
          "Amber warning above the match-review list: many uploaded cues only partly " +
          "overlap the lines they were paired with, as when the file is offset in time " +
          "or cut into different lines than the open file. Two short sentences.",
      },
      "importExport.review.matchedCount": {
        description:
          "First figure in the summary strip under the 'Review matches' heading: " +
          "how many incoming rows were paired with an existing line. On the review " +
          "of a file's target import it counts only those needing no decision — rows " +
          "to check and conflicts have their own figures beside it. Terse " +
          "count-plus-participle fragment sitting beside sibling fragments, so it " +
          "must stay short.",
        placeholders: {
          count: "Number of incoming rows that were paired with an existing line.",
        },
      },
      "importExport.review.toCheckCount": {
        description:
          "Amber figure in the summary strip under the 'Review matches' heading, " +
          "beside the matched count: how many paired rows were left unticked for the " +
          "user to check before importing (for example, the row's source text differs " +
          "from its line's). Terse count-plus-phrase fragment, must stay short.",
        placeholders: {
          count: "Number of paired rows waiting for the user to check them.",
        },
      },
      "importExport.review.rowNumber": {
        description:
          "Label of one row in the match-review lists when the uploaded spreadsheet " +
          "row has no reference of its own: the row's position in the uploaded file. " +
          "Shown in small monospace type above the row's text.",
        placeholders: {
          number: "The row's position in the uploaded file, counting from 1.",
        },
      },
      "importExport.review.cueNumber": {
        description:
          "Label of one subtitle cue in the match-review lists when the cue has no " +
          "timecode of its own: its position in the uploaded subtitle file. Shown in " +
          "small monospace type above the cue's text.",
        placeholders: {
          number: "The cue's position in the uploaded file, counting from 1.",
        },
      },
      "importExport.review.orderMatchWarning": {
        description:
          "Amber warning above the match-review list when rows were paired with lines " +
          "by position (row 1 to line 1, row 2 to line 2) because neither side had a " +
          "reference or timings to go by. Asks the user to check each row's source " +
          "text, shown beside it. Two short sentences.",
      },
      "importExport.review.orderMatchLinesUntimedCues": {
        description:
          "Amber warning above the match-review list when a subtitle file was dropped " +
          "on a file whose lines have no timings (a plain text source, say), so its " +
          "cues were paired with lines by position (cue 1 to line 1, and so on) " +
          "instead of by time. Asks the user to check the source text shown beside " +
          "each cue. Two short sentences.",
      },
      "importExport.review.orderMatchLinesUntimedRows": {
        description:
          "Amber warning above the match-review list when a spreadsheet with start " +
          "and end times was dropped on a file whose lines have no timings, so its " +
          "rows were paired with lines by position (row 1 to line 1, and so on) " +
          "instead of by time. Asks the user to check the source text shown beside " +
          "each row. Two short sentences.",
      },
      "importExport.review.orderMatchRowsUntimed": {
        description:
          "Amber warning above the match-review list when the open file's lines have " +
          "timings but some uploaded spreadsheet rows don't, so every row was paired " +
          "with a line by position (row 1 to line 1, and so on) instead of by time. " +
          "Asks the user to check each row's source text. Two short sentences.",
      },
      "importExport.review.countMismatchRows": {
        description:
          "Amber note above the match-review list when spreadsheet rows were paired " +
          "with lines by position and the two counts differ: one row added or left " +
          "out shifts every later row onto the wrong line. Figures are written as " +
          "'label: number' so no plural agreement is needed.",
        placeholders: {
          rows: "Number of rows in the uploaded file.",
          lines: "Number of lines in the open file.",
        },
      },
      "importExport.review.countMismatchCues": {
        description:
          "Amber note above the match-review list when subtitle cues were paired with " +
          "lines by position and the two counts differ: one cue added or left out " +
          "shifts every later cue onto the wrong line. Figures are written as " +
          "'label: number' so no plural agreement is needed.",
        placeholders: {
          rows: "Number of cues in the uploaded file.",
          lines: "Number of lines in the open file.",
        },
      },
      "importExport.review.countMismatchParagraphs": {
        description:
          "Amber note above the match-review list when a translated document was " +
          "paired with the open file paragraph by paragraph and the two have a " +
          "different number of paragraphs: one paragraph added or left out puts " +
          "every later paragraph onto the wrong lines. Figures are written as " +
          "'label: number' so no plural agreement is needed.",
        placeholders: {
          rows: "Number of paragraphs in the uploaded file.",
          lines: "Number of paragraphs in the open file.",
        },
      },
      "importExport.review.reasonBackwardsTimecode": {
        description:
          "Reason shown next to one entry in the list of uploaded cues that were not " +
          "paired with any line: the cue's end time is earlier than its start time, a " +
          "mistake in the uploaded file itself. Short sentence fragment.",
      },
      "importExport.review.reasonLostItsLine": {
        description:
          "Reason shown next to one entry in the list of uploaded cues that were not " +
          "paired with any line: the cue lay mostly on a line that another uploaded " +
          "cue was paired with instead, typically the second half of a line the " +
          "translator split in two. Short sentence fragment.",
      },
      "importExport.review.reasonNoLineInReach": {
        description:
          "Reason shown next to one entry in the list of uploaded cues that were not " +
          "paired with any line: no line of the open file plays close enough in time " +
          "to this cue. Short sentence fragment.",
      },
      "importExport.review.reasonNoReference": {
        description:
          "Reason shown next to one entry in the list of uploaded spreadsheet rows that " +
          "were not paired with any line: the row's reference cell (such as GEN 1:3) " +
          "is blank, so there is nothing to match it by. Short fragment.",
      },
      "importExport.review.reasonRefNotInFile": {
        description:
          "Reason shown next to one entry in the list of uploaded rows or verses that " +
          "were not paired with any line: no line of the open file carries this " +
          "reference (such as GEN 1:3), for example because of a typo or a verse the " +
          "file doesn't have. Short sentence.",
      },
      "importExport.review.reasonRefRepeated": {
        description:
          "Reason shown next to one entry in the list of uploaded rows or verses that " +
          "were not paired with any line: the same reference appears earlier in the " +
          "uploaded file, and that earlier row already took the line. Short sentence.",
      },
      "importExport.review.reasonBridgeOverSeparateLines": {
        description:
          "Reason shown next to one entry in the list of uploaded verses that were not " +
          "paired with any line: the uploaded text is one combined passage for several " +
          "verses (a 'verse bridge', such as verses 1-2), while the open file has a " +
          "separate line for each of those verses. Short sentence.",
        placeholders: {
          first: "First verse number of the combined passage, such as 1.",
          last: "Last verse number of the combined passage, such as 2.",
        },
      },
      "importExport.review.reasonPartOfBridgedLine": {
        description:
          "Reason shown next to one entry in the list of uploaded verses that were not " +
          "paired with any line: the open file holds this verse together with its " +
          "neighbours in one combined line (a 'verse bridge', such as verses 1-2), so " +
          "there is no line for this verse on its own. Short sentence.",
        placeholders: {
          first: "First verse number of the open file's combined line, such as 1.",
          last: "Last verse number of the open file's combined line, such as 2.",
        },
      },
      "importExport.review.replacesExisting": {
        description:
          "Amber warning line under one row of the match-review list, shown only " +
          "when accepting that row would overwrite a translation that is already " +
          "there. The word before the colon is a verb in the third person " +
          "describing what the incoming text would do; the existing translation " +
          "follows and is truncated if long.",
        placeholders: {
          text: "The translation currently stored for this line, shown so the user can " +
            "see what would be lost — do not translate the substituted value.",
        },
      },
      "importExport.review.rowAlreadyThere": {
        description:
          "Small grey tag on one row of the match-review list: the line already holds " +
          "exactly this text, so importing it would change nothing. Two or three words.",
      },
      "importExport.review.rivalHeading": {
        description:
          "Small heading inside an opened \"Contested\" row of the match-review list, " +
          "above the other uploaded cue(s) whose timing also fits this row's line.",
      },
      "importExport.review.rivalNotPlaced": {
        description:
          "Under a competing cue shown inside an opened \"Contested\" row: that cue is " +
          "not on any line at the moment (it is in the list of cues that found no line). " +
          "Two or three words.",
      },
      "importExport.review.rivalOnLine": {
        description:
          "Under a competing cue shown inside an opened \"Contested\" row: the line of " +
          "the open file that cue is on at the moment, named by that line's source text.",
        placeholders: {
          source: "The source text of the line the competing cue is on now.",
        },
      },
      "importExport.review.rowContestedPill": {
        description:
          "Small amber pill in the top-right corner of a review row that competed with " +
          "another cue for the same line. It is a toggle with a small arrow: clicking " +
          "it opens the row to compare the two cues. One word, the same word the " +
          "warning above the list uses.",
      },
      "importExport.review.rowSourceDiffersPill": {
        description:
          "Small amber pill in the top-right corner of one row of the match-review " +
          "list, shown when the original (source) text the uploaded spreadsheet row " +
          "carries doesn't match the source text of the line it was paired with, so " +
          "the pairing may be wrong. The row is left unticked. Two or three words, no " +
          "closing full stop.",
      },
      "importExport.review.rowSourceDiffers": {
        description:
          "Tooltip on the 'Source differs' pill of one row of the match-review list: " +
          "the uploaded row's original (source) text doesn't match the source text of " +
          "the line it was paired with. One sentence, no closing full stop.",
      },
      "importExport.review.rowBridgedPill": {
        description:
          "Small amber pill in the top-right corner of one row of the match-review " +
          "list, shown when the uploaded Scripture file bridged two or more verses " +
          "into one combined translation (Paratext writes that as '\\v 27-28') while " +
          "the open file keeps those verses as separate lines. The row is left " +
          "unticked. Two words, no closing full stop.",
      },
      "importExport.review.rowBridged": {
        description:
          "Tooltip on the 'Bridged verses' pill of one row of the match-review list: " +
          "the uploaded file translated a range of verses as one piece of text, the " +
          "open file keeps those verses apart, so the combined text is put on the " +
          "first verse of the range and the later verses of the range are left " +
          "without text of their own. Two or three sentences, no closing full stop.",
        placeholders: {
          first: "The first verse number of the bridged range, such as '27'.",
          last: "The last verse number of the bridged range, such as '28'.",
        },
      },
      "importExport.review.rowSharedOutPill": {
        description:
          "Small amber pill in the top-right corner of one row of the match-review " +
          "list. A paragraph of the uploaded translation came in a different number " +
          "of pieces than the open file's paragraph has lines, so its text was " +
          "divided among those lines; this row holds one part. The row stays " +
          "ticked unless the translation ran short. One or two words, no closing full stop.",
      },
      "importExport.review.rowSharedOut": {
        description:
          "Note that opens on a click of the 'Shared out' pill: the paragraph's " +
          "translation was divided among the paragraph's lines, so where one line " +
          "ends and the next begins may need moving. One sentence, no closing full stop.",
      },
      "importExport.review.rowSharedOutShort": {
        description:
          "The same note as for 'Shared out', when the paragraph's translation is " +
          "too short to give every line of the paragraph some text, so the last " +
          "lines get none and the row starts unticked. True for any script, with or " +
          "without spaces between words. One sentence, no closing full stop.",
      },
      "importExport.review.rowSameAsSource": {
        description:
          "Small amber pill in the top-right corner of one row of the match-review " +
          "list: the uploaded text for this line is exactly the line's original " +
          "(source) text, so it is probably not a translation. The row starts " +
          "unticked. A few words, no closing full stop.",
      },
      "importExport.review.rowWrittenAs": {
        description:
          "Small grey note beside the reference of one row in the match-review list, " +
          "shown when the uploaded file spelled the reference differently from the " +
          "line it matched (for example 'gen 1:2' for GEN 1:2): the row is labelled " +
          "with the line's own reference, and this says how the file wrote it. " +
          "Lower-case fragment, label then colon then the reference as typed.",
        placeholders: {
          ref: "The reference exactly as the uploaded file wrote it, such as 'gen 1:2'.",
        },
      },
      "importExport.review.rowIncomingSource": {
        description:
          "Small amber line inside one row of the match-review list, under the " +
          "paired line's own source text, showing the source text the uploaded " +
          "spreadsheet row carries — so the two can be compared when they don't " +
          "match. 'This row' is the uploaded spreadsheet row, not the open file. " +
          "Label, colon, then the text (truncated if long).",
        placeholders: {
          text: "The original (source) text from the uploaded row.",
        },
      },
      "importExport.review.sourceAligned": {
        description:
          "Grey note above the match-review list when spreadsheet rows were paired " +
          "with the open file's lines by comparing their original (source) text " +
          "rather than by position. Rows whose source text doesn't match their line " +
          "start unticked for the user to check. Two short sentences.",
      },
      "importExport.review.reasonSourceNotInFile": {
        description:
          "Reason shown next to one entry in the list of uploaded spreadsheet rows " +
          "that were not paired with any line: the row's original (source) text isn't " +
          "in the open file, as with a title row or a line deleted from the file. " +
          "Short sentence.",
      },
      "importExport.review.rowTimingDiffers": {
        description:
          "Small amber pill in the top-right corner of one row of the match-review " +
          "list, shown when the incoming subtitle's start or end time differs from " +
          "the time of the line it was paired with. Only the text is imported and " +
          "the line keeps its own time, so the pill tells the user to look at that " +
          "row. Two or three words, no closing full stop.",
      },
      "importExport.review.rowSharedTiming": {
        description:
          "Tooltip on the \"Same timing\" pill of a match-review row: another uploaded " +
          "cue has exactly the same start and end time, as when two people speak at " +
          "once, so which line each went to was decided only by their order in the " +
          "file. The Swap button beside the pill exchanges them. Short phrase ending " +
          "in an instruction.",
      },
      "importExport.review.rowSharedTimingPill": {
        description:
          "Small amber pill in the top-right corner of a match-review row whose cue " +
          "has exactly the same start and end time as another uploaded cue, as when " +
          "two people speak at once. Two words at most.",
      },
      "importExport.review.showAll": {
        description:
          "First option of a two-way switch above the match-review list: show every " +
          "row. Followed by how many rows there are. One word and the number.",
        placeholders: {
          count: "Number of rows in the review list, already formatted.",
        },
      },
      "importExport.review.showFilterAriaLabel": {
        description:
          "Screen-reader label of the two-way switch above the match-review list that " +
          "chooses between showing every row and only the rows that need checking.",
      },
      "importExport.review.showToCheck": {
        description:
          "Second option of the two-way switch above the match-review list: show only " +
          "the rows a person needs to look at (cues that competed for a line, cues " +
          "sharing a timing, and rows that would replace existing text). Followed by " +
          "how many there are. Two words and the number.",
        placeholders: {
          count: "Number of rows that need checking, already formatted.",
        },
      },
      "importExport.review.skippedCueCount": {
        description:
          "Amber figure in the summary strip under the 'Review matches' heading: how " +
          "many cues in the uploaded subtitle file never became rows at all, because " +
          "they had no text or a timing line that could not be read. The bracketed " +
          "part names those two causes.",
        placeholders: {
          count: "Number of cues in the uploaded file that produced no row.",
        },
      },
      "importExport.review.swap": {
        description:
          "Small button beside a competing cue inside an opened \"Contested\" row: puts " +
          "that cue on this row's line, and moves this row's cue to where the other one " +
          "was (another line, or the list of cues that found no line). One word.",
      },
      "importExport.review.matching": {
        description:
          "Heading shown while an uploaded file is being paired with the open " +
          "file's lines, above grey placeholder rows that pulse until the real " +
          "review list appears. Also read out by screen readers while the list " +
          "re-pairs after the shift tickbox changes. Short, ends with an ellipsis.",
      },
      "importExport.review.offsetEarlier": {
        description:
          "Label of a tickbox above the match-review list. Every timing in the " +
          "uploaded subtitle file is late by the same amount, so moving them all " +
          "earlier pairs far more cues with the right line. Ticked, the pairing " +
          "below uses the corrected timings; unticked, it uses them as delivered. Only " +
          "the pairing changes: the open file's own timings are never altered. Keep it short.",
        placeholders: {
          amount: "How far the timings move, already formatted: \"2 seconds\", or \"1:00:00\" (hours:minutes:seconds) for a shift of a minute or more.",
          count: "How many more lines pair closely with the correction applied.",
        },
      },
      "importExport.review.offsetEarlierWithRate": {
        description:
          "Label of a tickbox above the match-review list. Every timing in the " +
          "uploaded subtitle file is late by the same amount, so moving them all " +
          "earlier pairs far more cues with the right line. The same correction also " +
          "rescales the file's timings from one video frame rate to another " +
          "(\"adjust frame rate\"). Ticked, the pairing " +
          "below uses the corrected timings; unticked, it uses them as delivered. Only " +
          "the pairing changes: the open file's own timings are never altered. Keep it short.",
        placeholders: {
          amount: "How far the timings move, already formatted: \"2 seconds\", or \"1:00:00\" (hours:minutes:seconds) for a shift of a minute or more.",
          count: "How many more lines pair closely with the correction applied.",
        },
      },
      "importExport.review.offsetLater": {
        description:
          "Label of a tickbox above the match-review list. Every timing in the " +
          "uploaded subtitle file is early by the same amount, so moving them all " +
          "later pairs far more cues with the right line. Ticked, the pairing " +
          "below uses the corrected timings; unticked, it uses them as delivered. Only " +
          "the pairing changes: the open file's own timings are never altered. Keep it short.",
        placeholders: {
          amount: "How far the timings move, already formatted: \"2 seconds\", or \"1:00:00\" (hours:minutes:seconds) for a shift of a minute or more.",
          count: "How many more lines pair closely with the correction applied.",
        },
      },
      "importExport.review.offsetLaterWithRate": {
        description:
          "Label of a tickbox above the match-review list. Every timing in the " +
          "uploaded subtitle file is early by the same amount, so moving them all " +
          "later pairs far more cues with the right line. The same correction also " +
          "rescales the file's timings from one video frame rate to another " +
          "(\"adjust frame rate\"). Ticked, the pairing " +
          "below uses the corrected timings; unticked, it uses them as delivered. Only " +
          "the pairing changes: the open file's own timings are never altered. Keep it short.",
        placeholders: {
          amount: "How far the timings move, already formatted: \"2 seconds\", or \"1:00:00\" (hours:minutes:seconds) for a shift of a minute or more.",
          count: "How many more lines pair closely with the correction applied.",
        },
      },
      "importExport.review.title": {
        description:
          "Heading of the step where the user checks which incoming rows were " +
          "paired with which existing lines of the project before any translation " +
          "is saved. Imperative instruction acting as a step title; 'matches' are " +
          "the pairings the system proposes.",
      },
      "importExport.review.uncoveredCellCount": {
        description:
          "Figure in the summary strip under the 'Review matches' heading when " +
          "filling the translations of the file the user currently has open: how " +
          "many lines of that file got no translation from the uploaded file. Count " +
          "plus noun phrase plus a past participle meaning 'left without a match'.",
        placeholders: {
          count: "Number of lines in the open file the upload did not supply a translation " +
            "for.",
        },
      },
      "importExport.review.uncoveredListTitle": {
        description:
          "Title of a collapsible list under the summary strip naming every line of " +
          "the open file that received no translation from the upload.",
      },
      "importExport.review.uncoveredSourceCellCount": {
        description:
          "Figure in the summary strip under the 'Review matches' heading when " +
          "importing paired original-and-translation rows: how many lines of " +
          "original text in the project got no translation from the uploaded file. " +
          "Count plus noun phrase plus a past participle meaning 'left without a " +
          "match'.",
        placeholders: {
          count: "Number of existing original-text lines the upload did not supply a " +
            "translation for.",
        },
      },
      "importExport.review.unmatchedListTitle": {
        description:
          "Title of a collapsible list under the summary strip naming every cue of " +
          "the uploaded subtitle file that was not paired with any line, each with " +
          "the reason.",
      },
      "importExport.review.unmatchedRowsListTitle": {
        description:
          "Title of a collapsible list under the summary strip naming every row of " +
          "the uploaded spreadsheet that was not paired with any line of the open " +
          "file, each with the reason.",
      },
      "importExport.review.unmatchedVersesListTitle": {
        description:
          "Title of a collapsible list under the summary strip naming every verse " +
          "of the uploaded scripture (USFM) file that was not paired with any line " +
          "of the open file, each with the reason.",
      },
      "importExport.review.unmatchedRowCount": {
        description:
          "Figure in the summary strip under the 'Review matches' heading: how many " +
          "rows of the uploaded file could not be paired with anything in the " +
          "project and will therefore be ignored. Count plus noun phrase, no verb.",
        placeholders: {
          count: "Number of uploaded rows that were not paired with anything.",
        },
      },
      "importExport.review.unmatchedCueCount": {
        description:
          "Figure in the summary strip under the 'Review matches' heading for an " +
          "uploaded subtitle file: how many of its cues could not be paired with any " +
          "line and will therefore be ignored. Count plus noun phrase, no verb.",
        placeholders: {
          count: "Number of uploaded subtitle cues that were not paired with anything.",
        },
      },
      "importExport.review.unmatchedVerseCount": {
        description:
          "Figure in the summary strip under the 'Review matches' heading for an " +
          "uploaded scripture (USFM) file: how many of its verses could not be paired " +
          "with any line and will therefore be ignored. Count plus noun phrase, no verb.",
        placeholders: {
          count: "Number of uploaded verses that were not paired with anything.",
        },
      },
      "importExport.spreadsheet.acceptedFormats": {
        description:
          "Caption in small grey text under the drag-and-drop area, listing the " +
          "file kinds this importer accepts. Only the conjunction joining the three " +
          "format names is translated; the format names themselves are file-format " +
          "identifiers that stay as they are.",
      },
      "importExport.spreadsheet.description": {
        description:
          "Explanatory sentence under the spreadsheet import heading. Tells the " +
          "user which file kinds are accepted and promises that a column-mapping " +
          "step comes before anything is imported. The parenthesised list names the " +
          "kinds of data a column can hold: the original text, its translation, the " +
          "reference that identifies a line, the speaking character, and the " +
          "start/end times.",
      },
      "importExport.spreadsheet.dropZoneHint": {
        description:
          "Invitation inside the dashed drag-and-drop area on the spreadsheet and " +
          "paired-translation import panels. Deliberately unfinished: the sentence " +
          "continues into the 'Choose file' button rendered directly beneath it, so " +
          "keep the trailing 'or' (or its equivalent) leading into that button.",
      },
      "importExport.spreadsheet.legacyXlsUnsupported": {
        description:
          "Error shown in red under the drop area when the chosen file is an " +
          "old-style Excel workbook. Two sentences: a statement that the old " +
          "workbook format cannot be read, then the concrete remedy of re-saving in " +
          "a newer format. The file extensions are literal and stay untranslated.",
      },
      "importExport.spreadsheet.noDataRows": {
        description:
          "Error shown after the user confirms the column mapping on the general " +
          "spreadsheet importer but every row turned out to be empty in the column " +
          "they nominated as the original text. First sentence states the outcome, " +
          "second suggests what to check.",
      },
      "importExport.spreadsheet.noSheetsFound": {
        description:
          "Error shown in red under the drop area when an Excel workbook was read " +
          "successfully but turned out to contain no worksheets at all, so there is " +
          "nothing to import. Single short statement of fact.",
      },
      "importExport.spreadsheet.selectSheetHint": {
        description:
          "Sentence under the 'Select a sheet' heading, shown when importing paired " +
          "source-and-translation rows or filling an existing file's translations. " +
          "Explains why the extra step exists and asks the user to choose exactly " +
          "one worksheet.",
      },
      "importExport.spreadsheet.selectSheetTitle": {
        description:
          "Heading of the step that appears when an uploaded Excel workbook holds " +
          "more than one worksheet and the user must pick which one to import. " +
          "Imperative instruction acting as a step title.",
      },
      "importExport.spreadsheet.selectSheetUnitHint": {
        description:
          "Sentence under the 'Select a sheet' heading on the general spreadsheet " +
          "importer. Unlike the paired-import wording it explains the rule rather " +
          "than giving an instruction: one worksheet becomes one imported file, so " +
          "only one can be chosen at a time.",
      },
      "importExport.spreadsheet.sendingCells": {
        description:
          "Reassurance line under the 'Uploading…' heading while an imported " +
          "spreadsheet is being saved, naming what is happening. 'Cells' are the " +
          "individual translatable lines the spreadsheet was split into.",
      },
      "importExport.spreadsheet.sheetRowCount": {
        description:
          "Second line of a selectable worksheet card on the 'Select a sheet' step, " +
          "telling the user how big that worksheet is. A bare count plus the noun " +
          "for a spreadsheet row, with no verb.",
        placeholders: {
          count: "Number of rows the worksheet contains.",
        },
      },
      "importExport.spreadsheet.sourceUnavailable": {
        description:
          "Failure message shown when the import is committed but the browser can " +
          "no longer read the file the user picked earlier, for instance because it " +
          "was moved or renamed in the meantime. Statement of fact with no closing " +
          "full stop, since it is rendered as an error line.",
      },
      "importExport.spreadsheet.title": {
        description:
          "Heading at the top of the spreadsheet import panel, shown when the user " +
          "has chosen to import a comma- or tab-separated file or an Excel " +
          "workbook. Short noun phrase naming the panel, not an instruction.",
      },
      "importExport.declaredLanguage.laneMismatch": {
        description:
          "Warning toast after an import whose file declares a target language " +
          "different from the lane the rows were imported into. The import has " +
          "already succeeded; this only tells the user the two disagree. Not a " +
          "question and not a block.",
        placeholders: {
          declared: "The target language the file itself declared, verbatim.",
          lane: "The language of the lane the user imported into, verbatim.",
        },
      },
      // AQU-1365: the Import dialog's "What are you importing?" choice and its
      // translation path (choose the file a translation belongs to, open it, review).
      "importExport.intent.groupLabel": {
        description:
          "Accessible name and visible question above the two cards at the top of the Import dialog's first screen, where the user says whether the file is new source text or a translation of a file already in the project. Short question addressed to the user.",
      },
      "importExport.intent.source.title": {
        description:
          "Title of the first card in the Import dialog's 'What are you importing?' choice, preselected: the upload becomes new files in the project that will be translated FROM. Short noun phrase.",
      },
      "importExport.intent.source.description": {
        description:
          "One-line hint under the 'New source text' card in the Import dialog, saying what choosing it does. Short sentence.",
      },
      "importExport.intent.translation.title": {
        description:
          "Title of the second card in the Import dialog's 'What are you importing?' choice: the upload is the translated (target) text of a file already in the project. Short noun phrase; keep the word for 'translation'.",
      },
      "importExport.intent.translation.description": {
        description:
          "One-line hint under the 'A translation' card in the Import dialog. 'Target text' is the translated text, as opposed to the source text being translated from; people look for the word 'target', so keep it recognisable.",
      },
      "importExport.intent.translation.noFiles": {
        description:
          "Shown in place of the file picker, and as the tooltip of the disabled 'A translation' card, when the project has no files yet, so there is nothing a translation could go into. Two short sentences.",
      },
      "importExport.translation.destinationLabel": {
        description:
          "Label of the searchable file picker on the Import dialog's translation screen: the user chooses which project file the uploaded translation belongs to. 'It' is the uploaded translation. Short question.",
      },
      "importExport.translation.destinationPlaceholder": {
        description:
          "Text on the file picker on the Import dialog's translation screen while no file is chosen yet. Short imperative.",
      },
      "importExport.translation.searchPlaceholder": {
        description:
          "Placeholder and accessible name of the search box inside the file picker on the Import dialog's translation screen. Short imperative.",
      },
      "importExport.translation.noMatches": {
        description:
          "Shown in the file picker on the Import dialog's translation screen when the search matches no project file. Short sentence.",
      },
      "importExport.translation.fillsLanguage": {
        description:
          "Sentence under the file picker on the Import dialog's translation screen, saying what the import will do. 'It' is the uploaded translation; it only fills lines that have no translation yet, and the user reviews every match first.",
        placeholders: {
          language: "Name of the language the project translates into (the active target lane), e.g. 'Siberian Tatar'. Do not translate the substituted value.",
        },
      },
      "importExport.translation.fillsNoLanguage": {
        description:
          "Same sentence as the one naming the language, used when the project's target language is not known. 'It' is the uploaded translation.",
      },
      "importExport.translation.heldNeedsFile": {
        description:
          "Shown on the Import dialog's translation screen after the user dropped a file before choosing which project file it belongs to. The upload waits until a file is chosen.",
        placeholders: {
          fileName: "Name of the uploaded file, e.g. 'JON-tatar.csv'. Do not translate the substituted value.",
        },
      },
      "importExport.translation.heldForBook": {
        description:
          "Shown on the Import dialog's translation screen under a dropped file that is waiting for its destination, when the file names a Bible book that exactly one project file holds. A button offering that file follows it. Short sentence.",
        placeholders: {
          book: "English name of the Bible book the uploaded file is for, e.g. 'Jonah'. Do not translate the substituted value.",
        },
      },
      "importExport.translation.heldImportInto": {
        description:
          "Button under a dropped file waiting on the Import dialog's translation screen: start importing it as the translation of the one project file that holds its book. Nothing happens until it is clicked. Imperative.",
        placeholders: {
          fileName: "Display name of the project file that holds the upload's book, e.g. 'Jonah' or 'JON-source.usfm'. Do not translate the substituted value.",
        },
      },
      "importExport.translation.heldSeveralForBook": {
        description:
          "Shown under a dropped file waiting on the Import dialog's translation screen when two or more project files hold the Bible book the file is for, so none is offered and the user picks one in the file picker above. Two short sentences.",
        placeholders: {
          book: "English name of the Bible book the uploaded file is for, e.g. 'Jonah'. Do not translate the substituted value.",
        },
      },
      "importExport.translation.heldNoFileForBook": {
        description:
          "Shown under a dropped file waiting on the Import dialog's translation screen when no project file holds the Bible book the file is for, so none is offered and the user picks one in the file picker above. Two short sentences.",
        placeholders: {
          book: "English name of the Bible book the uploaded file is for, e.g. 'Genesis'. Do not translate the substituted value.",
        },
      },
      "importExport.translation.removeHeld": {
        description:
          "Link beside the name of a dropped file waiting on the Import dialog's translation screen; removes that file so another can be dropped. Single verb.",
      },
      "importExport.translation.continue": {
        description:
          "Button on the Import dialog's translation screen that starts reviewing a dropped file once its destination file is chosen. Single verb.",
      },
      "importExport.translation.oneFileAtATime": {
        description:
          "Error on the Import dialog's translation screen when the user drops several files at once; a translation is imported one file at a time. Short imperative sentence.",
      },
      "importExport.translation.titleInto": {
        description:
          "Title of the Import dialog while a translation is opened and reviewed for a project file. Imperative phrase naming the destination.",
        placeholders: {
          fileName: "Display name of the project file the translation goes into, e.g. 'Jonah'. Do not translate the substituted value.",
        },
      },
      "importExport.translation.opening": {
        description:
          "Status line on the Import dialog while the destination file is opened in the editor and its lines load, before the review can start. Keep the trailing ellipsis.",
        placeholders: {
          fileName: "Display name of the project file being opened. Do not translate the substituted value.",
        },
      },
      "importExport.translation.openFailed": {
        description:
          "Error on the Import dialog when the destination file's lines failed to load, shown with a 'Try again' button. Two short sentences.",
        placeholders: {
          fileName: "Display name of the project file that failed to open. Do not translate the substituted value.",
        },
      },
      "importExport.translation.tryAgain": {
        description:
          "Button under the error shown when the destination file failed to open on the Import dialog; loads it again. Short imperative.",
      },
      "importExport.translation.fileGone": {
        description:
          "Shown on the Import dialog's translation screen when the file chosen as the destination was deleted while it was being opened. Short sentence.",
      },
      "importExport.validateOnImport.label": {
        description:
          "Checkbox label at the bottom of the Import dialog, ticked by default. When ticked, any already-translated text the import brings in is marked validated once, by the person importing. \"Validated\" is the app's term for a reviewed, approved translation. Sentence case.",
      },
      "importExport.validateOnImport.hint": {
        description:
          "Helper sentence under the \"Mark imported translations as validated\" checkbox in the Import dialog. Says what ticking it does: the imported translation counts as validated by the reader, and AI drafting uses validated text as its examples.",
      },
      "importExport.validateOnImport.blockedRole": {
        description:
          "Shown under the \"Mark imported translations as validated\" checkbox in the Import dialog when it is disabled because the project requires a higher role to validate. The import still works; the text comes in unvalidated.",
      },
      "importExport.validateOnImport.blockedAllowlist": {
        description:
          "Shown under the \"Mark imported translations as validated\" checkbox in the Import dialog when it is disabled because the project names specific people who may validate and the reader is not one of them. The import still works; the text comes in unvalidated.",
      },
      "importExport.translation.backToChooser": {
        description:
          "Accessible name of the back arrow in the Import dialog's title while a translation is being opened or reviewed; returns to choosing which file it translates. Never shown as text.",
      },
      "importExport.translation.otherWays": {
        description:
          "Small section heading on the Import dialog's translation screen, above two options besides dropping a file: eBible (published Bible translations) and a paired source + translation spreadsheet. Sentence case.",
      },
      "importExport.translation.chooseFileFirst": {
        description:
          "Hint under 'Other ways to bring in a translation' while no project file is chosen yet; both options stay disabled until one is. Short imperative sentence.",
      },
      "importExport.translation.fileHasNoLines": {
        description:
          "Shown on the Import dialog when the user chose eBible or a paired spreadsheet for a project file that has no lines, so nothing can be matched or filled. One sentence.",
        placeholders: {
          fileName: "Display name of the chosen project file, e.g. 'Jonah'. Do not translate the substituted value.",
        },
      },
      "importExport.translation.titleProposalsInto": {
        description:
          "AQU-1673: title of the Import dialog while a translation is opened and reviewed " +
          "with 'Stage as proposals for review' ticked — the matches will be staged for " +
          "approval rather than written. Sibling of importExport.translation.titleInto; " +
          "the wording must make the difference obvious, since the review looks the same.",
        placeholders: {
          fileName: "Display name of the project file the proposals are for, e.g. 'Jonah'. Do not translate the substituted value.",
        },
      },
      "importExport.translation.proposeForReview": {
        description:
          "AQU-1673: label of a checkbox on the Import dialog's translation screen, above " +
          "the drop zone. Ticked, the reviewed matches are staged as proposals behind the " +
          "approval gate instead of written into the file. Short noun phrase; the same " +
          "words are quoted in importExport.translation.otherWaysWriteDirectly, so keep " +
          "them identical.",
      },
      "importExport.translation.proposeForReviewHint": {
        description:
          "AQU-1673: one-line explanation under the 'Stage as proposals for review' " +
          "checkbox. Must say that nothing is written to the file until a proposal is " +
          "approved. Two short sentences.",
      },
      "importExport.translation.otherWaysWriteDirectly": {
        description:
          "AQU-1673: hint under 'Other ways to bring in a translation' while 'Stage as " +
          "proposals for review' is ticked; both options are disabled then, because eBible " +
          "and a paired spreadsheet only ever write into the file. Quotes the checkbox " +
          "label (importExport.translation.proposeForReview) verbatim.",
      },
      // AQU-1365: "Is this a translation?", asked on the New source text path
      // before any cell is created, when an upload's book is already in the
      // project or its header says it is in the target language.
      "importExport.translationCheck.sameBookTitle": {
        description:
          "Title of the Import dialog when an uploaded file is for a book the project already has. Statement, not a question.",
        placeholders: { book: "Display name of the project file that already holds this book, e.g. 'Jonah'. Do not translate the substituted value." },
      },
      "importExport.translationCheck.languageToo": {
        description:
          "Extra sentence on the same screen when the uploaded file's header also names the language the project translates into. 'It' is the uploaded file.",
        placeholders: { language: "Name of the project's target language that the uploaded file's header names, e.g. 'Siberian Tatar'. Do not translate the substituted value." },
      },
      "importExport.translationCheck.severalSameBook": {
        description:
          "Shown instead of the usual question when the project already has two or more files for the uploaded file's book, so it can't say which one it belongs to. Two sentences.",
        placeholders: { fileName: "Name of the uploaded file, e.g. 'JON-tatar.usfm'. Do not translate the substituted value.", book: "Display name of the project file that already holds this book, e.g. 'Jonah'. Do not translate the substituted value." },
      },
      "importExport.translationCheck.multiBookTitle": {
        description:
          "Title of the Import dialog when one uploaded file holds several Bible books and some of them are already in the project. Statement.",
      },
      "importExport.translationCheck.multiBookBody": {
        description:
          "Explains that screen: a translation is imported into one project file at a time, so a file holding several books can only be imported as new source text here. Two sentences.",
        placeholders: {
          fileName: "Name of the uploaded file, e.g. 'JON-tatar.usfm'. Do not translate the substituted value.",
          books: "The names of the project files that already hold some of its books, already joined into a list, e.g. 'Jonah and Ruth'. Do not translate the substituted value.",
        },
      },
      "importExport.translationCheck.languageTitle": {
        description:
          "Title of the Import dialog when an uploaded file's header says it is in the language the project translates into, although it was uploaded as new source text. Short statement.",
      },
      "importExport.translationCheck.languageBody": {
        description:
          "Explains that screen: the upload says it is in the target language, and a translation belongs in a file already in the project. Two sentences.",
        placeholders: { fileName: "Name of the uploaded file, e.g. 'JON-tatar.usfm'. Do not translate the substituted value.", language: "Name of the project's target language that the uploaded file's header names, e.g. 'Siberian Tatar'. Do not translate the substituted value." },
      },
      // AQU-1365 review: the check's answers when the upload can only come in as
      // source text, and a Contributor's empty project.
      "importExport.translationCheck.sameBookPlain": {
        description:
          "Opening sentence of the '{book} is already in this project' screen. When the upload could be a translation, the question 'What is it?' follows it; when it can't be imported as one (its format, or its language belongs to another lane), it stands alone. One sentence.",
        placeholders: {
          fileName: "Name of the uploaded file, e.g. 'JON-tatar.usfm'. Do not translate the substituted value.",
          book: "Display name of the project file that already holds this book, e.g. 'Jonah'. Do not translate the substituted value.",
        },
      },
      "importExport.translationCheck.severalSameBookPlain": {
        description:
          "Shown when the project already has two or more files for the uploaded file's book and the upload can't be imported as a translation anyway (its format, or another lane's language). One sentence.",
        placeholders: {
          fileName: "Name of the uploaded file, e.g. 'JON-tatar.usfm'. Do not translate the substituted value.",
          book: "Display name of the project file that already holds this book, e.g. 'Jonah'. Do not translate the substituted value.",
        },
      },
      "importExport.translationCheck.formatSourceOnly": {
        description:
          "Extra sentence on the 'Is this a translation?' screens when the uploaded file's format (for example USX) can't be imported as a translation, so only the source-text answers are offered. One sentence.",
      },
      "importExport.translationCheck.otherLane": {
        description:
          "Extra sentences on the 'Is this a translation?' screens when the uploaded file's header names a language this project translates into, but not in the language lane open in the editor. A translation import only fills the open lane, so it isn't offered. 'It' is the uploaded file. Two sentences.",
        placeholders: {
          language: "Name of a language the project translates into in a lane other than the one open in the editor, e.g. 'Russian'. Do not translate the substituted value.",
        },
      },
      "importExport.translationCheck.otherLaneBody": {
        description:
          "Explains the 'This looks like a translation' screen when the language the upload names belongs to a language lane other than the one open in the editor. Two sentences.",
        placeholders: {
          fileName: "Name of the uploaded file, e.g. 'JON-tatar.usfm'. Do not translate the substituted value.",
          language: "Name of a language the project translates into in a lane other than the one open in the editor, e.g. 'Russian'. Do not translate the substituted value.",
        },
      },
      "importExport.intent.translation.noFilesLead": {
        description:
          "Shown to a Contributor (who can import translations but not new source text) when the project has no files yet: as the tooltip of the disabled Import button and of the disabled 'A translation' card. Two short sentences.",
      },
      "importExport.intent.translation.noFilesMaintainer": {
        description:
          "The same message as noFilesLead, for an organization that has raised its import floor to Maintainer (AQU-2304), so the role named as the one who can add a source text is a maintainer rather than a project lead. Shown to anyone below that floor — a Contributor, and now a project lead too — when the project has no files yet. Two short sentences.",
      },
      "importExport.intent.translation.laneArchived": {
        description:
          "Tooltip of the disabled 'A translation' card when the language open in the editor has been archived (AQU-1463). A translation import fills the open language, so this one is not a destination any more. The second sentence is the way out, and is the reason this is not phrased as a refusal: the member switches language and the import works again.",
        placeholders: {
          lane: "The archived language's own label, e.g. 'Spanish'. Content — do not translate.",
        },
      },
      "importExport.translationCheck.manyTitle": {
        description:
          "Title of the Import dialog when several files were uploaded together and some of them look like translations of files already in the project. Statement.",
      },
      "importExport.translationCheck.manyBody": {
        description:
          "Explains that screen and how to import a translation instead ('A translation' is the Import dialog's choice of that name; keep it quoted and matching its translation). Count-governed.",
        placeholders: {
          count: "How many of the uploaded files look like translations; also governs the plural form.",
          files: "The names of those uploaded files, already joined into a list. Do not translate the substituted value.",
        },
      },
      // AQU-1365 (PR 3 pass): the answers on the 'Is this a translation?'
      // screens, drawn as cards: a title, and one line saying what it does.
      "importExport.translationCheck.whatIsIt": {
        description:
          "Question closing the '{book} is already in this project' screen, after the sentence saying the uploaded file is for a book the project already has. 'It' is the uploaded file; the cards below answer it (a translation of that book, a new version of its source text, or a separate source text).",
      },
      "importExport.translationCheck.option.translation.title": {
        description:
          "Title of the first answer card on the '{book} is already in this project' screen: the uploaded file is the translation of that existing file. Answers 'What is it?'. Short noun phrase.",
        placeholders: { book: "Display name of the project file that already holds this book, e.g. 'Jonah'. Do not translate the substituted value." },
      },
      "importExport.translationCheck.option.translation.description": {
        description:
          "Line under that card saying what choosing it does: the upload fills the existing file's translation lines that are still empty, after the user reviews each match. Two short sentences.",
        placeholders: { book: "Display name of the project file that already holds this book, e.g. 'Jonah'. Do not translate the substituted value." },
      },
      "importExport.translationCheck.option.update.title": {
        description:
          "Title of an answer card on the '{book} is already in this project' screen: the uploaded file is a newer version of that file's source (original-language) text. Answers 'What is it?'. Short noun phrase.",
        placeholders: { book: "Display name of the project file that already holds this book, e.g. 'Jonah'. Do not translate the substituted value." },
      },
      "importExport.translationCheck.option.update.description": {
        description:
          "Line under that card saying what choosing it does: the existing file's source lines are updated in place from the upload, and its translations, comments and audio recordings stay. Two short sentences.",
        placeholders: { book: "Display name of the project file that already holds this book, e.g. 'Jonah'. Do not translate the substituted value." },
      },
      "importExport.translationCheck.option.separate.title": {
        description:
          "Title of an answer card on the 'Is this a translation?' screens when the upload's book is already in the project: it is a different source text, to be added as a file of its own next to the existing one. Short noun phrase.",
      },
      "importExport.translationCheck.option.newSource.title": {
        description:
          "Title of the answer card on the 'This looks like a translation' screen for importing the upload as new source text after all. Matches the 'New source text' choice on the Import dialog's first screen. Short noun phrase.",
      },
      "importExport.translationCheck.option.addAsSource.description": {
        description:
          "Line under the 'A separate source text' and 'New source text' cards saying what choosing them does: the upload is added as new source text, and the files already in the project are left untouched. Two short sentences.",
      },
      "importExport.translationCheck.option.chooseFile.title": {
        description:
          "Title of the answer card on the 'Is this a translation?' screens that says the upload is a translation, when the screen can't tell which existing file it translates. Short noun phrase.",
      },
      "importExport.translationCheck.option.chooseFile.description": {
        description:
          "Line under that card saying what choosing it does: the user picks which existing file the upload translates, then reviews each match before anything is saved. One sentence.",
      },
      "importExport.translationCheck.option.leaveOut.title": {
        description:
          "Title of the suggested answer card on the 'Some of these look like translations' screen: skip the uploaded files that look like translations. Count-governed by how many files are left out (not shown): 'it' for one, 'those' for several. Short imperative.",
      },
      "importExport.translationCheck.option.leaveOut.description": {
        description:
          "Line under that card saying what choosing it does: only the other uploaded files are imported, as new source text. Count-governed by how many OTHER files are imported.",
        placeholders: { count: "How many of the uploaded files will be imported; also governs the plural form." },
      },
      "importExport.translationCheck.option.importAll.title": {
        description:
          "Title of the answer card on the 'Some of these look like translations' screen that ignores the warning. Short imperative.",
      },
      "importExport.translationCheck.option.importAll.description": {
        description:
          "Line under that card saying what choosing it does: every uploaded file is added as new source text, including the ones that look like translations. One sentence.",
      },
      "importExport.review.useOtherFile": {
        description:
          "Link-style button after the amber note on the translation import's match review that says the uploaded file is for another book. Runs the same upload against the project file that holds that book. Imperative.",
        placeholders: {
          fileName: "Display name of the project file the upload is for, e.g. 'Ruth'. Do not translate the substituted value.",
        },
      },

      // JSON key picker (AQU-525) — the step between dropping a .json source
      // file and importing it, where the user ticks which of the document's
      // values hold translatable text. "Key" is the JSON sense throughout:
      // the name a value sits under, shown as its path (`app.title`,
      // `messages[2]`). Keys and paths are code, never translated.
      "importExport.jsonKeys.description": {
        description:
          "Instruction under the key-picker's heading, naming the file being configured and promising that anything left unticked stays in the document and comes back unchanged on export.",
        placeholders: {
          fileName: "Name of the uploaded JSON file, e.g. 'en.json'. Do not translate the substituted value.",
        },
      },
      "importExport.jsonKeys.groupCount": {
        description:
          "Count beside one JSON key in the picker, saying how many of the values under that key are ticked. Sits next to the key's path, so it reads as '3 of 5'.",
        placeholders: {
          selected: "Number of values under this key that are ticked for translation.",
          total: "Total number of translatable values under this key.",
        },
      },
      "importExport.jsonKeys.selectedCount": {
        description:
          "Running total under the key picker, counting the ticked values across the whole document. Sits next to the import button, which is disabled while the count is zero.",
        placeholders: {
          selected: "Number of values ticked for translation across the document.",
          total: "Total number of translatable values in the document.",
        },
      },
      "importExport.jsonKeys.moreInKey": {
        description:
          "Shown under one JSON key in the picker when it holds more values than the picker lists individually. The unlisted values are still covered by the key's own checkbox, so this is a note about the list's length, not about anything being left out of the import.",
        placeholders: {
          count: "Number of this key's values not listed individually.",
        },
      },
      "importExport.jsonKeys.noStrings": {
        description:
          "Failure message when an uploaded JSON file parses but holds no translatable text at all — every value is a number, boolean, null or an empty string. Nothing is imported.",
        placeholders: {
          fileName: "Name of the uploaded JSON file, e.g. 'numbers.json'. Do not translate the substituted value.",
        },
      },
      "importExport.status.downloadedJsonValuesTranslated": {
        description:
          "Success-status message after a JSON round-trip export, counting the values that carried a translation into the downloaded document. Counts values rather than paragraphs because a JSON cell is one value under one key.",
        placeholders: {
          fileName: "Name of the downloaded file, e.g. 'en.json'. Do not translate the substituted value.",
          count: "Number of values that carried a translation into the exported document.",
        },
      },
      // AQU-2426: importing and splitting recordings.
      "importExport.recordingChoice.title": { description: "Title of the last step of importing an audio or video file that came with no subtitle file: the person chooses to bring it in whole or transcribe it.", placeholders: { name: "The recording's file name, e.g. 'Session 4.mp3'." } },
      "importExport.recordingChoice.titleMany": { description: "Title of the last step of importing several audio or video files that came with no subtitle file; one choice covers all of them.", placeholders: { count: "How many recordings (always 2 or more)." } },
      "importExport.recordingChoice.description": { description: "Description under the title of the last import step for one recording with no subtitle file. Says why there is a choice. 'Lines' are the file's rows of text and audio." },
      "importExport.recordingChoice.descriptionMany": { description: "Description under the title when several recordings with no subtitle file are imported together; one choice applies to all.", placeholders: { count: "How many recordings (always 2 or more)." } },
      "importExport.recordingChoice.wholeNote": { description: "Note under the recording's name in the last import step: what the 'Import' button (bring it in whole) does. '⋯' is the More menu." },
      "importExport.recordingChoice.wholeNoteMany": { description: "Same note as importExport.recordingChoice.wholeNote, for several recordings." },
      "importExport.recordingChoice.captionsNotRead": { description: "Note in the last import step when ONE film (.mp4) or recording (.m4a) was too big to be read for captions stored inside it, so it is offered as if it had none. Says so and what to do.", placeholders: { name: "The file's name, e.g. 'Episode 101.mp4'.", maxSize: "The size limit, e.g. '95.0 MB'." } },
      "importExport.recordingChoice.captionsNotReadMany": { description: "The same note when SEVERAL of the files being imported were too big to be read for captions stored inside them.", placeholders: { count: "How many files were not checked.", maxSize: "The size limit, e.g. '95.0 MB'." } },
      "importExport.recordingChoice.inAll": { description: "Label of the total row under a list of recordings to import, before their total length.", maxLength: 20 },
      "importExport.recordingChoice.list": { description: "Accessible name of the list of recordings in the last import step (screen readers only)." },
      "importExport.recordingChoice.import": { description: "Button in the last import step for a recording with no subtitle file: bring the recording (or all of them) in whole, as one line each, without transcribing it. The note above the buttons already says it comes in whole, so this is just the verb. Sits beside 'Import and transcribe…'.", maxLength: 32 },
      "importExport.recordingChoice.importTranscribe": { description: "Button in the last import step: transcribe the recording to find its lines; the next step shows what it will cost before anything runs. The ellipsis means a step follows.", maxLength: 32 },
      "importExport.recordingChoice.whyNot": { description: "Accessible label of the (i) button beside a greyed 'Import and transcribe…' (screen readers only); a click opens the reason." },
      "importExport.recordingChoice.costTitle": { description: "Title of the step that shows what transcribing one recording will cost, before it runs.", placeholders: { name: "The recording's file name." } },
      "importExport.recordingChoice.costTitleMany": { description: "Title of the cost step when several recordings are transcribed together.", placeholders: { count: "How many recordings." } },
      "importExport.recordingChoice.transcribeAndImport": { description: "Primary button of the cost step: import the recording(s) and transcribe them, finding their lines.", maxLength: 32 },
      "importExport.recordingChoice.findsLines": { description: "Note in the cost step: what transcribing does to the recording." },
      "importExport.recordingChoice.later": { description: "Added after the reason transcription isn't available, in the last import step." },
      // COMEANDSEE slice 2 (board 78): the dubbing-episode import preview. An
      // episode of a dubbed film arrives as a subtitle file, a dubbing cue file
      // (what is actually SAID in the film, each cue naming its speaker), a
      // subtitle character sheet and the film. One import makes two linked files
      // from them: "<episode> · Subtitles" (text) and "<episode> · Dub" (audio).
      "importExport.landing.localFolder.title": { description: "Card title in the Import dialog for linking a local folder on the user's computer for live source sync and translation write-back.", maxLength: 32 },
      "importExport.landing.localFolder.hint": { description: "Short muted qualifier next to the Local folder sync card title in the Import dialog.", maxLength: 20 },
      "importExport.landing.localFolder.description": { description: "One-sentence description on the Local folder sync card in the Import dialog explaining live source watching and translation write-back." },
      "importExport.localFolder.checking": { description: "Loading label while checking IndexedDB for a linked local folder on this project." },
      "importExport.localFolder.unsupportedTitle": { description: "Heading shown on browsers without the File System Access API (e.g. Safari/Firefox)." },
      "importExport.localFolder.unsupportedBody": { description: "Explanation shown on browsers without File System Access API suggesting Chrome, Edge, or Aquilla Desktop." },
      "importExport.localFolder.unlinkedTitle": { description: "Heading of the unlinked local folder sync card inviting the user to link a folder." },
      "importExport.localFolder.unlinkedBody": { description: "Description explaining live virtual-revision imports and automatic translation write-back." },
      "importExport.localFolder.linkButton": { description: "Primary button that opens the folder picker to link a local directory.", maxLength: 24 },
      "importExport.localFolder.statusWatching": { description: "Status badge when live folder watching is active.", maxLength: 20 },
      "importExport.localFolder.statusSyncing": { description: "Status badge while a folder sync pass is running.", maxLength: 20 },
      "importExport.localFolder.statusPermission": { description: "Status badge when the browser requires a click to re-grant folder access.", maxLength: 24 },
      "importExport.localFolder.statusPaused": { description: "Status badge when live folder watching is paused.", maxLength: 20 },
      "importExport.localFolder.statusError": { description: "Status badge when the last folder sync pass reported an error.", maxLength: 20 },
      "importExport.localFolder.statusLinked": { description: "Default status badge when a folder is linked and idle.", maxLength: 20 },
      "importExport.localFolder.backendDesktop": { description: "Badge indicating native Tauri desktop folder watcher.", maxLength: 24 },
      "importExport.localFolder.backendBrowser": { description: "Badge indicating Web File System Access API folder link.", maxLength: 24 },
      "importExport.localFolder.filesTracked": { description: "Pluralized count of tracked source files in the linked folder.", placeholders: { count: "Number of tracked source files." } },
      "importExport.localFolder.lastSynced": { description: "Timestamp label showing when the folder last finished syncing.", placeholders: { time: "Localized time string." } },
      "importExport.localFolder.resumeAccess": { description: "Button prompting the browser to re-grant read/write permission for the linked folder.", maxLength: 28 },
      "importExport.localFolder.syncNow": { description: "Button that triggers an immediate source + translation sync pass.", maxLength: 20 },
      "importExport.localFolder.pause": { description: "Button that pauses automatic live folder watching.", maxLength: 20 },
      "importExport.localFolder.resume": { description: "Button that resumes automatic live folder watching.", maxLength: 20 },
      "importExport.localFolder.unlink": { description: "Button that unlinks the local folder from the project.", maxLength: 20 },
      "importExport.localFolder.unlinkAria": { description: "Accessible label for the unlink local folder button." },
      "importExport.localFolder.includeSubfolders": { description: "Switch label for scanning nested subdirectories inside the linked folder." },
      "importExport.localFolder.includeSubfoldersHint": { description: "Helper text explaining that output folders and dot-folders are always skipped." },
      "importExport.localFolder.writeBack": { description: "Switch label for automatically exporting translations back into the linked folder." },
      "importExport.localFolder.writeBackHint": { description: "Helper text explaining debounced automatic export after edits or remote sync." },
      "importExport.localFolder.presetLabel": { description: "Label for the dropdown of output path & filename template presets." },
      "importExport.localFolder.presetCustom": { description: "Dropdown option shown when the user enters a custom output path template." },
      "importExport.localFolder.templateLabel": { description: "Label for the editable relative output path template input.", placeholders: { folder: "Linked folder display name." } },
      "importExport.localFolder.tokensLabel": { description: "Prefix label before the clickable template placeholder chips ({stem}, {lang}, etc.).", maxLength: 16 },
      "importExport.localFolder.examplePrefix": { description: "Live preview showing an example resolved output path.", placeholders: { path: "Resolved relative file path like translations/genesis_fr.usfm." } },
      "importExport.localFolder.validatedOnly": { description: "Switch label for restricting write-back to validated cells only." },
      "importExport.localFolder.validatedOnlyHint": { description: "Helper text explaining that unvalidated drafts are omitted when Validated cells only is on." },
      "importExport.localFolder.thisComputerTitle": { description: "Section title on the This computer page listing linked project folders." },
      "importExport.localFolder.thisComputerDescription": { description: "Section description under Synced project folders on the This computer page." },
      "importExport.localFolder.thisComputerEmpty": { description: "Empty-state message when no project folders are linked on this computer." },
      "importExport.localFolder.thisComputerProject": { description: "Label showing which Aquilla project a folder is linked to.", placeholders: { name: "Project name or ID." } },
      "importExport.localFolder.thisComputerOpenProject": { description: "Button linking from a synced folder row directly to its Aquilla project.", maxLength: 24 },
      "importExport.localFolder.thisComputerUnlinkAria": { description: "Accessible label for unlinking a specific folder from the This computer list.", placeholders: { folder: "Folder name." } },
      // AQU-3025
      "importExport.dialog.audioCharacterModeLabel": { description: "Choice for how exported audio is divided: one file for each character.", maxLength: 28 },
      "importExport.dialog.audioLineModeLabel": { description: "Choice for how exported audio is divided: one file for each line.", maxLength: 28 },
      "importExport.dialog.subtitleTargetSubtitleLabel": { description: "Choice of which subtitle file to export: the translated lines.", placeholders: { format: "File format, e.g. VTT." } },
      "importExport.dialog.subtitleTargetSubtitleHint": { description: "Explains the choice importExport.dialog.subtitleTargetSubtitleLabel." },
      "importExport.dialog.subtitleTargetAudioLabel": { description: "Choice of which subtitle file to export: what was said on the recordings.", placeholders: { format: "File format, e.g. VTT." } },
      "importExport.dialog.subtitleTargetAudioHint": { description: "Explains the choice importExport.dialog.subtitleTargetAudioLabel." },
      "importExport.status.audioNoEncoder": { description: "Why an audio export was refused." },
      "importExport.status.audioNoAacEncoder": { description: "Why an audio export was refused. AAC is the sound format inside M4A files." },
      "importExport.status.audioNoWebAssembly": { description: "Why an audio export was refused. WebAssembly is a browser feature; Lockdown Mode is a setting on Apple devices." },
      "importExport.status.audioWebAssemblyBlocked": { description: "Why an audio export was refused, mostly in an old desktop app." },
      "importExport.status.audioEncoderUnavailable": { description: "Why an audio export was refused: part of the app itself did not download." },
      "importExport.localFolder.linkedToast": { description: "Confirmation after a folder on this computer is linked to the project.", placeholders: { name: "The folder's name." } },
      "importExport.localFolder.linkFailed": { description: "Error when linking a folder failed and gave no reason." },
      "importExport.localFolder.syncErrors": { description: "Error after syncing a linked folder.", placeholders: { reason: "The first error, often naming a file." } },
      "importExport.localFolder.syncUpToDate": { description: "Confirmation after syncing a linked folder found nothing to do." },
      "importExport.localFolder.synced": { description: "Confirmation after syncing a linked folder.", placeholders: { changes: "What was done, a comma-separated list such as '2 imported, 1 exported'." } },
      "importExport.localFolder.syncedImported": { description: "Status note in the project's local-folder card, inside importExport.localFolder.synced. New files brought into the project.", placeholders: { count: "How many files." } },
      "importExport.localFolder.syncedRevised": { description: "Status note in the project's local-folder card, inside importExport.localFolder.synced. Files already in the project that were updated.", placeholders: { count: "How many files." } },
      "importExport.localFolder.syncedExported": { description: "Status note in the project's local-folder card, inside importExport.localFolder.synced. Translations written to the folder.", placeholders: { count: "How many files." } },
      "importExport.localFolder.invalidTemplate": { description: "Error after syncing a linked folder whose output path setting cannot be used.", placeholders: { reason: "What is wrong with it: one of the importExport.localFolder.template* sentences." } },
      "importExport.localFolder.templateEmpty": { description: "Error under the box for the output path of a linked folder." },
      "importExport.localFolder.templateInvalidCharacter": { description: "Error under the box for the output path of a linked folder." },
      "importExport.localFolder.templateAbsolute": { description: "Error under the box for the output path of a linked folder: it starts at the top of the disk." },
      "importExport.localFolder.templateEscapes": { description: "Error under the box for the output path of a linked folder. Keep the two dots as they are." },
      "importExport.localFolder.templateForbiddenCharacter": { description: "Error under the box for the output path of a linked folder." },
      "importExport.localFolder.templateNeedsSubfolder": { description: "Error under the box for the output path of a linked folder. Keep 'translations/...' as it is.", placeholders: { langToken: "The literal text {lang}, which people type into the box." } },
      "importExport.localFolder.templateOverwritesSource": { description: "Error under the box for the output path of a linked folder.", placeholders: { path: "Path of the source file.", langToken: "The literal text {lang}, which people type into the box." } },
    },
  },
  surfaces: [],
})
