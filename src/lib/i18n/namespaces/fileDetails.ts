import { defineNamespace } from "./types"

export const fileDetails = defineNamespace({
  keys: {
    "fileDetails.menuItem": "File details",
    "fileDetails.importedAs": "Imported as {name}",
    "fileDetails.type": "Type",
    "fileDetails.corpus": "Corpus",
    "fileDetails.bookCode": "Book code",
    "fileDetails.segments": "Segments",
    "fileDetails.ordering": "Ordering",
    "fileDetails.orderingTimeline": "Timeline (timecodes)",
    "fileDetails.orderingSequence": "Sequence",
    "fileDetails.languages": "Languages",
    "fileDetails.sourceLanguage": "Declared source language",
    "fileDetails.targetLanguage": "Declared target language",
    "fileDetails.imported": "Imported",
    "fileDetails.progress": "Progress",
    "fileDetails.progressValue": "{translated}% translated · {validated}% validated",
    // Media redesign slice 2: a language that counts its recordings.
    "fileDetails.audioProgressValue": "{recorded} of {total} lines recorded · {approved} validated",
    "fileDetails.bothProgressValue": "{done} of {total} lines done on text and audio",
    // Question 276 (Sam, Dec 10): a file's own Delivers, over its language's.
    "fileDetails.delivers": "Delivers",
    "fileDetails.deliversInfoLabel": "About what this file delivers",
    "fileDetails.deliversInfo": "A file delivers what its language does. A project lead can set it for this file only; its progress then counts by that.",
    "fileDetails.deliversLanguageDefault": "Language default ({value})",
    "fileDetails.deliversSetForFile": "Set for this file",
    "fileDetails.deliversLanguageNotSet": "Language default (not chosen yet, counts as Text)",
    "fileDetails.deliversSourceAria": "Where {file} takes what it delivers from",
    "fileDetails.rename": "Rename",
    "fileDetails.reimport": "Re-import",
    "fileDetails.renameDialogTitle": "Rename file",
    "fileDetails.moveToCorpus": "Move to corpus…",
    "fileDetails.downloadOriginal": "Download original",
    "fileDetails.deleteRequiresRole": "Deleting files requires the Project Lead role or above.",
  },
  context: {
    _context: {
      description:
        "The 'File details' modal, opened from a file row's overflow (⋯) menu in the " +
        "workspace sidebar and from the editor's File options menu, under This file. " +
        "Shows a metadata table (label on the left, value on the " +
        "right) followed by a column of file action buttons; actions the user lacks " +
        "permission for are disabled with an explanatory sentence underneath.",
    },
    keys: {
      "fileDetails.menuItem": {
        description:
          "Menu item in the file row's overflow menu and the editor's File options menu " +
          "that opens the File details modal. " +
          "Noun phrase naming what will be shown, not an action verb.",
        maxLength: 24,
      },
      "fileDetails.importedAs": {
        description:
          "Subtitle under the modal heading, shown when the file was renamed after " +
          "import; tells the user the file's original name.",
        placeholders: {
          name: "The file's original name at import time, verbatim. Do not translate.",
        },
      },
      "fileDetails.type": {
        description:
          "Metadata row label for the file's source format (value is an acronym like " +
          "USFM or DOCX). Short noun.",
        maxLength: 20,
      },
      "fileDetails.delivers": {
        description:
          "Metadata row label: what the file delivers — Text, Audio, or Text and audio. Same word " +
          "as the 'Delivers' choice in Project settings → Languages.",
        maxLength: 20,
      },
      "fileDetails.deliversInfoLabel": {
        description: "Screen-reader label of the (i) button beside 'Delivers'; it opens a short explanation.",
      },
      "fileDetails.deliversInfo": {
        description:
          "Explanation opened by the (i) beside 'Delivers': a file follows its language's Delivers " +
          "choice unless a project lead sets one for this file; its progress is then counted by it.",
      },
      "fileDetails.deliversLanguageDefault": {
        description:
          "Choice in a small menu beside 'Delivers' (and the read-only value): the file follows its " +
          "language's choice. Same pattern as 'Organization default (…)' on Project settings.",
        placeholders: { value: "The language's choice, already translated: Text, Audio, or Text and audio." },
      },
      "fileDetails.deliversLanguageNotSet": {
        description:
          "Same choice and read-only value as 'Language default (…)', when the file's language has no " +
          "Delivers choice yet; such a language counts its lines by their text.",
      },
      "fileDetails.deliversSetForFile": {
        description:
          "Choice in the same menu: the file has its own Delivers value, set in the control beside it. " +
          "Counterpart of 'Set for this project' on Project settings.",
        maxLength: 32,
      },
      "fileDetails.deliversSourceAria": {
        description: "Screen-reader name of the menu choosing between the language's Delivers and the file's own.",
        placeholders: { file: "The file's name (user content). Do not translate." },
      },
      "fileDetails.corpus": {
        description:
          "Metadata row label for the corpus group the file belongs to (e.g. OT/NT for " +
          "biblical books). 'Corpus' is a product term for a named group of files.",
        maxLength: 20,
      },
      "fileDetails.bookCode": {
        description:
          "Metadata row label for the file's stable scripture book code (e.g. GEN). " +
          "Only shown for scripture files.",
        maxLength: 20,
      },
      "fileDetails.segments": {
        description:
          "Metadata row label for the number of translatable segments (cells) in the " +
          "file. Plural noun; the value is a bare number.",
        maxLength: 20,
      },
      "fileDetails.ordering": {
        description:
          "Metadata row label for how the file's segments are ordered. The value is " +
          "one of the two ordering names below.",
        maxLength: 20,
      },
      "fileDetails.orderingTimeline": {
        description:
          "Ordering value for time-based files (audio/video/subtitles): segments sort " +
          "by their timecodes. The parenthetical clarifies the mechanism.",
      },
      "fileDetails.orderingSequence": {
        description:
          "Ordering value for text files: segments sort by their intrinsic sequence " +
          "(e.g. verse order). Single noun.",
      },
      "fileDetails.languages": {
        description:
          "Metadata row label for the file's language pair. The value is rendered as " +
          "'source → target' language codes.",
        maxLength: 20,
      },
      "fileDetails.sourceLanguage": {
        description:
          "Metadata row label for the source language this file DECLARED at import — " +
          "what the file says about itself, which may disagree with the language of the " +
          "lane its rows are in. The value is a language name or code. Translate " +
          "'declared' as 'stated' / 'as claimed by the file', not as a setting the user " +
          "chose. Shown next to the declared target language (AQU-1596).",
        maxLength: 32,
      },
      "fileDetails.targetLanguage": {
        description:
          "Metadata row label for the target language this file DECLARED at import — " +
          "what the file says about itself, which may disagree with the lane its rows " +
          "are in. The value is a language name or code. Translate 'declared' as " +
          "'stated' / 'as claimed by the file'. It is import information, not the " +
          "lane's language (AQU-1596).",
        maxLength: 32,
      },
      "fileDetails.imported": {
        description:
          "Metadata row label for the date the file was imported. Past participle used " +
          "as a label; the value is a locale-formatted date.",
        maxLength: 20,
      },
      "fileDetails.progress": {
        description:
          "Metadata row label for the file's translation progress. The value is the " +
          "progressValue string below.",
        maxLength: 20,
      },
      "fileDetails.audioProgressValue": {
        description:
          "Progress row value for a language that delivers audio: lines recorded out of " +
          "all lines, and lines whose recording is approved.",
        placeholders: {
          recorded: "Already-formatted count of lines with a recording.",
          total: "Already-formatted count of the file's lines.",
          approved: "Already-formatted count of lines with an approved recording.",
        },
      },
      "fileDetails.bothProgressValue": {
        description:
          "Progress row value for a language that delivers text and audio: lines whose " +
          "text is validated AND whose recording is approved, out of all lines.",
        placeholders: {
          done: "Already-formatted count of lines done on both halves.",
          total: "Already-formatted count of the file's lines.",
        },
      },
      "fileDetails.progressValue": {
        description:
          "Progress row value combining two percentages, separated by a middle dot. " +
          "'Translated' counts segments with a draft; 'validated' counts segments " +
          "approved by a reviewer.",
        placeholders: {
          translated: "Whole number 0–100: percentage of segments with a translation.",
          validated: "Whole number 0–100: percentage of segments validated by a reviewer.",
        },
      },
      "fileDetails.rename": {
        description:
          "Action button that closes the modal and starts inline renaming of the file " +
          "in the sidebar. Imperative verb.",
        maxLength: 24,
      },
      "fileDetails.reimport": {
        description:
          "Overflow-menu item on a file row that opens a dialog to replace or copy " +
          "that file from a newly chosen source file. Imperative verb with a hyphen.",
        maxLength: 24,
      },
      "fileDetails.renameDialogTitle": {
        description:
          "Title of the dialog opened from the chapter-row File options menu to rename the current file.",
      },
      "fileDetails.moveToCorpus": {
        description:
          "Action button that opens a dialog to move the file into a different corpus " +
          "(named file group). Ends with an ellipsis because a dialog follows.",
        maxLength: 30,
      },
      "fileDetails.downloadOriginal": {
        description:
          "Sidebar and overview action that downloads the exact original file that was imported, " +
          "without injecting translations. Imperative verb plus noun.",
        maxLength: 28,
      },
      "fileDetails.deleteRequiresRole": {
        description:
          "Sentence under the disabled delete button explaining the required project " +
          "role. 'Project Lead' is a role name shown elsewhere in the app; translate it " +
          "consistently with the members page.",
      },
    },
  },
  surfaces: [],
})
