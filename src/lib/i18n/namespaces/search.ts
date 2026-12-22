import { defineNamespace, plural } from "./types"

/**
 * search — AQU-511 wave 2.
 *
 * Covers the search dock panel (SearchDockPanel), the full-screen parallel-
 * passages / find-and-replace dialog (ParallelPassagesPanel), the "expand all
 * results" main-area view (SearchResultsView), and the translation-memory
 * examples popover (ExamplePanel).
 *
 * Two strings are deliberately NOT here:
 * - The bare word "Search" as a mode label/aria-label reuses `nav.search`
 *   (nav already carries it) rather than a `search.search` twin.
 * - "Loading…" in the Bible-resources reader reuses `common.loading`
 *   verbatim rather than a new key.
 *
 * Pluralization: every string here whose grammatical number changes with a count
 * is one key holding a `plural({ … })` record of CLDR category → string, and the
 * component passes the count instead of choosing a branch — `translate()`
 * selects the category through `Intl.PluralRules` for the active locale. Strings
 * where the noun doesn't inflect stay a plain single key.
 */
export const search = defineNamespace({
  keys: {
    // Mode toggle (dock panel + full-panel mode tabs)
    "search.mode.replace": "Replace",
    "search.mode.replaceTooltip": "Find & replace",
    "search.mode.bible": "Bible",
    "search.mode.bibleTooltip": "Bible data",
    "search.mode.passages": "Passages",

    // Scope toggle (dock panel + full panel)
    "search.scope.label": "Search scope",

    "search.openFullPanel": "Open full search panel",

    // Search input placeholders shared verbatim between dock and dialog
    "search.placeholderProject": "Search project…",
    "search.placeholderFile": "Search {fileName}…",
    "search.ariaLabelProject": "Search project",

    "search.noResults": "No results",

    // Dock panel — idle / result states
    "search.dock.typeToSearchFile": "Type to search this file",
    "search.dock.typeToSearchProject": "Type to search the project",
    "search.resultCount": plural({
      one: "{count} result",
      other: "{count} results",
    }),
    "search.dock.expandAllAriaLabel": "Expand all results",
    "search.dock.expandAllLabel": "Expand all",
    "search.dock.moreResults": "{count} more — open full panel for all results",
    "search.dock.moreResultsUncounted": "More results — open full panel for all results",
    "search.resultCountOf": "{shown} of {total}",
    "search.resultCountOfAtLeast": "{shown} of {total} or more",
    // A list cut at the most one search returns (the full dialog and the
    // expanded results)
    "search.cap.showingFirstOf":
      "Showing first {shown} of {total} matches — narrow the search to see more",
    "search.cap.showingFirst": "Showing first {shown} matches — narrow the search to see more",
    "search.dock.replaceHint": "Find & replace with a preview of changes is available in the full panel.",
    "search.dock.openReplace": "Open find & replace",

    // Dock panel — Bible resources (Aquifer) mode
    "search.bible.backToResults": "Back to results",
    "search.bible.openExternal": "Open on bibletranslation.org",
    "search.bible.truncated": "Truncated — open the full page on bibletranslation.org.",
    "search.bible.notesFor": "Notes for {ref}",
    "search.bible.searchPlaceholder": "Search Bible data…",
    "search.bible.searchAriaLabel": "Search Bible data",
    "search.bible.noResults": "No Bible data found",
    "search.bible.idleHint":
      "Search bibletranslation.org for people, places, terms, and translation notes.",

    // Replace (shared by the dock's "open full panel" hint and the dialog's
    // Replace mode — the actual replace UI only exists in the dialog)
    "search.replace.includeCellAriaLabel": "Include {location} in replace",
    "search.replace.cellLocation": "{location}",
    "search.replace.samePlace": "{location} ({index} of {total})",
    "search.replace.filePosition": "{fileName} · {position}",
    "search.replace.linePosition": "Line {position}",
    "search.replace.unnamedPlace": "Cell",
    "search.replace.matchCount": "{count} replacements in this cell",
    "search.replace.placeholder": "Replacement text…",
    "search.replace.ariaLabel": "Replacement text",
    "search.find.matchCase": "Match case",
    "search.find.wholeWord": "Match whole word",
    "search.find.useRegexp": "Use regular expression",
    "search.find.invalidRegexp": "Invalid regular expression",
    "search.replace.preserveCase": "Preserve case",
    "search.replace.clearsValidation":
      "Replacing text clears validation — it must be re-reviewed.",
    "search.replace.skippedNotice": plural({
      one: "{count} match skipped — crosses formatting tags.",
      other: "{count} matches skipped — cross formatting tags.",
    }),
    // AQU-2923 — an InDesign cell whose stored layout no longer matches its
    // own source cannot take a replacement. Before, the first such cell
    // aborted the whole batch behind a browser alert() quoting an internal
    // cell path; now the rest are replaced and these are named by row.
    "search.replace.blockedNotice": plural({
      one: "{count} cell could not be replaced: its InDesign layout no longer matches its text. Open it and retranslate it, then try again.",
      other: "{count} cells could not be replaced: their InDesign layout no longer matches their text. Open them and retranslate them, then try again.",
    }),
    "search.replace.blockedRow": "Row {number}",
    "search.replace.blockedRowAria": "Go to row {number}, which could not be replaced",
    "search.replace.appliedResult": plural({
      one: "Replaced {count} cell.",
      other: "Replaced {count} cells.",
    }),
    "search.replace.appliedResultWithSkipped": plural({
      one: "Replaced {count} cell ({skipped} skipped — formatting tags).",
      other: "Replaced {count} cells ({skipped} skipped — formatting tags).",
    }),
    "search.replace.affectedCount": plural({
      one: "{count} cell affected",
      other: "{count} cells affected",
    }),
    "search.replace.selectNone": "Select none",
    "search.replace.cellListAriaLabel": "Cells to replace",
    "search.replace.readOnlyTooltip": "Replace requires contributor access on these files",
    "search.replace.notWiredTooltip": "Replace isn't available here yet",
    "search.replace.applying": "Applying…",
    "search.replace.applyButtonCount": plural({
      one: "Replace {count} cell",
      other: "Replace {count} cells",
    }),
    "search.replace.applyButtonAll": "Replace all",
    "search.replace.noSource": "No source text for this cell",
    "search.replace.targetOnlyReason":
      "Replace changes the translation only. Each match shows the source text so you can check the wording.",
    "search.replace.sourceMatchNotReplaced": "Source text match — not replaced",
    "search.replace.cutNotice":
      "Only the first {shown} of {total} matching cells are in this list. Replace changes cells in this list only; the other {remaining} will not change. Search again after replacing to reach them.",
    "search.replace.cutNoticeUncounted":
      "Only the first {shown} matching cells are in this list, and there are more. Replace changes cells in this list only; the rest will not change. Search again after replacing to reach them.",

    // Result row column badge (aria-hidden decorative label on a search hit)

    // Full-panel dialog chrome
    "search.dialog.titlePassages": "Parallel passages",
    "search.dialog.titleReplace": "Find & replace",
    "search.dialog.scopeFile": "File: {fileName}",
    "search.dialog.scopeCurrentFile": "Current file",
    "search.dialog.scopeEntireProject": "Entire project",
    "search.dialog.placeholderPassages": "Search parallel passages across all projects…",
    "search.dialog.ariaLabelPassages": "Search parallel passages across all projects",
    "search.dialog.placeholderScoped": "Search {scope}…",
    "search.dialog.ariaLabelScoped": "Search {scope}",
    "search.dialog.placeholderReplaceProject": "Find in project…",
    "search.dialog.ariaLabelReplaceProject": "Find in project",
    "search.dialog.placeholderReplaceScoped": "Find in {scope}…",
    "search.dialog.ariaLabelReplaceScoped": "Find in {scope}",
    "search.dialog.controlsAriaLabel": "Panel controls",
    "search.dialog.modeLabel": "Search mode",
    "search.dialog.contentSideLabel": "Content side",
    "search.side.both": "Both",
    "search.side.sourceText": "Source text",
    "search.side.translation": "Translation",
    "search.dialog.openFileHint": "Open a file to enable file-scoped search.",
    "search.dialog.replaceSectionHeading": "Replace (translation only)",
    "search.dialog.idlePassages":
      "Type to find parallel passages — results show the source text and the translation side by side.",
    "search.dialog.idleReplace": "Type a search term above to find translation cells to replace.",
    "search.dialog.idleSearchFile": "Type to search across the open file.",
    "search.dialog.idleSearchProject": "Type to search across the project.",
    "search.dialog.noResultsFor": "No results for",

    // Expanded "results as editor" view
    "search.expanded.header": "Search results",
    "search.expanded.forQuery": "for “{query}”",
    "search.expanded.fileCount": plural({
      one: "{count} file",
      other: "{count} files",
    }),
    "search.expanded.summary": "{results} in {files}",
    "search.expanded.close": "Close search results",

    // Translation-memory examples popover
    "search.examples.usedForDraft": plural({ one: "{count} example used for this draft", other: "{count} examples used for this draft" }),
    "search.examples.count": plural({
      one: "{count} example",
      other: "{count} examples",
    }),
    "search.examples.popoverAriaLabel": "Translation examples",

    // TM-style fuzzy matches inside the examples popover (AQU-1393)
    "search.examples.matchPercent": "{percent}% match",
    "search.examples.exactMatch": "100% match",
    "search.examples.looseLabel": "Example",
    "search.examples.insert": "Insert",
    "search.examples.insertAriaLabel": "Insert this translation into the target cell",
    "search.examples.originTranslationMemory": "TM · {fileName}",
    "search.examples.originFile": "{fileName}",
    "search.examples.diffAddedAriaLabel": "only in this match",
    "search.examples.diffRemovedAriaLabel": "only in this cell",
  },
  context: {
    _context: {
      description:
        "Search across a project: the always-visible dock panel, the full-screen " +
        "search/parallel-passages/find-and-replace dialog it can expand into, the " +
        "'expand all results' view that opens in the main editor area, and the " +
        "translation-memory examples popover shown beside a cell. Most controls sit " +
        "in a narrow dock or a modal toolbar, competing for space with icons and tabs.",
      screenshot: "search",
    },
    keys: {
      "search.mode.replace": {
        description:
          "Short visible label on the Replace mode toggle/tab, in both the dock panel " +
          "and the full dialog's mode tabs. Sits beside an icon; keep it to one word.",
      },
      "search.mode.replaceTooltip": {
        description:
          "Tooltip AND accessible name (aria-label) of the dock's Replace mode toggle. " +
          "Longer than the visible 'Replace' label because it also functions as the " +
          "screen-reader announcement.",
      },
      "search.mode.bible": {
        description:
          "Short visible label on the Bible-resources mode toggle. Sits beside an icon; " +
          "one word.",
      },
      "search.mode.bibleTooltip": {
        description:
          "Tooltip AND accessible name (aria-label) of the dock's Bible-resources mode " +
          "toggle, which searches bibletranslation.org reference material.",
      },
      "search.mode.passages": {
        description:
          "Mode-tab label in the full dialog for parallel-passage search (cross-project " +
          "verse matching, not this project's cells).",
      },
      "search.scope.label": {
        description:
          "Accessible name (aria-label) of the File/Project scope toggle, read by screen " +
          "readers before the two tab options.",
      },
      "search.openFullPanel": {
        description:
          "Tooltip AND aria-label on the icon button that expands the dock panel into " +
          "the full-screen search dialog.",
      },
      "search.placeholderProject": {
        description:
          "Input placeholder shown in both the dock panel and the full dialog's search " +
          "box when the scope is the whole project (not a single file). Placeholder text " +
          "only — see 'search.ariaLabelProject' for the accessible name.",
      },
      "search.ariaLabelProject": {
        description:
          "Accessible name (aria-label) of the full dialog's search box when scope is " +
          "the whole project. Distinct key from 'search.placeholderProject' — the " +
          "placeholder's trailing ellipsis must not be read aloud as part of the field's " +
          "name (AQU-511 wave-3 finding 6).",
      },
      "search.placeholderFile": {
        description:
          "Input placeholder shown in the dock panel's search box when scoped to a " +
          "single file.",
        placeholders: {
          fileName: "The open file's display name, e.g. 'Genesis.sfm'. Not translated.",
        },
      },
      "search.noResults": {
        description:
          "Empty-state message shown when a search returned zero hits — used in the " +
          "dock panel's result list and the expanded main-area results view.",
      },
      "search.dock.typeToSearchFile": {
        description:
          "Dock panel idle-state hint, shown before the user has typed anything, when " +
          "scope is set to the current file.",
      },
      "search.dock.typeToSearchProject": {
        description:
          "Dock panel idle-state hint, shown before the user has typed anything, when " +
          "scope is set to the whole project.",
      },
      "search.resultCount": {
        description:
          "Result-count label. Shown in the dock panel's result group and the full dialog's " +
          "results footer.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "search.dock.expandAllAriaLabel": {
        description: "Accessible name (aria-label) of the same expand-all icon button.",
      },
      "search.dock.expandAllLabel": {
        description: "Visible text label next to the expand-all icon.",
      },
      "search.dock.moreResults": {
        description:
          "Shown below a truncated result list (only the first 50 hits render inline) " +
          "telling the user how many more exist and that the full dialog shows all of them.",
        placeholders: { count: "How many additional hits beyond the 50 shown are not listed." },
      },
      "search.dock.moreResultsUncounted": {
        description:
          "Same line as 'search.dock.moreResults', for a search where the app knows there " +
          "are more hits than the 50 shown but not how many (a whole-word or regular-" +
          "expression search over a very large project).",
      },
      "search.resultCountOf": {
        description:
          "Result-count label when the list was cut short: how many hits are listed out " +
          "of how many the search matched, e.g. '50 of 63'. Replaces 'search.resultCount' " +
          "in the dock panel's result group and the full dialog's results footer. Kept " +
          "to two numbers and one joining word: the dock is narrow.",
        placeholders: {
          shown: "How many hits are listed.",
          total: "How many hits the search matched in all. Always larger than 'shown'.",
        },
      },
      "search.resultCountOfAtLeast": {
        description:
          "Same label as 'search.resultCountOf' when the total is a minimum, not an exact " +
          "count: there are at least that many hits and may be more.",
        placeholders: {
          shown: "How many hits are listed.",
          total: "The fewest hits the search can have matched.",
        },
      },
      "search.cap.showingFirstOf": {
        description:
          "Notice above the result list in the full search dialog (Search and Passages " +
          "modes) and in the expanded-results view, when the search matched more than " +
          "the most one search returns (500). The list is complete up to that number " +
          "and cannot be extended, so the advice is to make the search more specific.",
        placeholders: {
          shown: "How many matches are listed.",
          total: "How many matches the search has in all. Always larger than 'shown'.",
        },
      },
      "search.cap.showingFirst": {
        description:
          "Same notice as 'search.cap.showingFirstOf' when the app knows there are more " +
          "matches than it lists but not how many.",
        placeholders: { shown: "How many matches are listed." },
      },
      "search.dock.replaceHint": {
        description:
          "Explanatory note in the dock's Replace mode, telling the user the diff-preview " +
          "replace workflow lives in the full dialog, not the dock itself.",
      },
      "search.dock.openReplace": {
        description:
          "Button in the dock's Replace mode that opens the full Find & Replace dialog.",
      },
      "search.bible.backToResults": {
        description:
          "Accessible name (aria-label) of the back-arrow icon button that returns from " +
          "a Bible-resources reader page to the resource search results.",
      },
      "search.bible.openExternal": {
        description:
          "Tooltip AND aria-label on the external-link icon that opens the current " +
          "resource page on the bibletranslation.org website in a new tab.",
      },
      "search.bible.truncated": {
        description:
          "Notice shown under a Bible-resources reader page when its text was cut off " +
          "for length, pointing the user to the full page on the source site.",
      },
      "search.bible.notesFor": {
        description:
          "Quick-lookup button offered when a cell is focused, opening translation notes " +
          "for that verse.",
        placeholders: {
          ref: "Canonical Scripture reference of the focused cell, e.g. 'RUT 1:8'. Not translated.",
        },
      },
      "search.bible.searchPlaceholder": {
        description:
          "Placeholder text on the Bible-resources search box (people, places, terms, " +
          "translation notes from bibletranslation.org). Placeholder text only — see " +
          "'search.bible.searchAriaLabel' for the accessible name.",
      },
      "search.bible.searchAriaLabel": {
        description:
          "Accessible name (aria-label) of the Bible-resources search box. Distinct key " +
          "from 'search.bible.searchPlaceholder' — the placeholder's trailing ellipsis " +
          "must not be read aloud as part of the field's name, and a translator must be " +
          "able to word the accessible name differently from the placeholder " +
          "(AQU-511 wave-3 finding 6).",
      },
      "search.bible.noResults": {
        description:
          "Empty-state message when a Bible-resources search returns no hits. Distinct " +
          "from the generic 'search.noResults' because this searches an external " +
          "reference site, not the project's own cells.",
      },
      "search.bible.idleHint": {
        description:
          "Idle-state hint in the Bible-resources search box before the user types " +
          "anything, describing what kinds of things can be found there.",
      },
      "search.replace.includeCellAriaLabel": {
        description:
          "Accessible name (aria-label) of the checkbox beside a replace-diff preview " +
          "row, letting a screen-reader user identify which place it toggles. The " +
          "place is a verse reference or other readable location, never an id.",
        placeholders: {
          location: "Readable place of the match, e.g. 'Genesis 1:1' or 'Notes · 4'. Not translated.",
        },
      },
      "search.replace.cellLocation": {
        description:
          "Location label above a Find & Replace match. The whole label is the " +
          "readable place (a verse reference, a section, or a file and position). " +
          "There is no other wording to translate.",
        placeholders: {
          location: "Readable place of the match, e.g. 'Genesis 1:1'. Not translated.",
        },
      },
      "search.replace.samePlace": {
        description:
          "Location label above a Find & Replace match when another match has the " +
          "same place, so a verse split across rows can be told apart. 'of' is the " +
          "only word to translate. Example: 'Genesis 1:1 (2 of 2)'.",
        placeholders: {
          location: "Readable place shared by these matches, e.g. 'Genesis 1:1'. Not translated.",
          index: "Which of the matches this is, in file order, starting at 1.",
          total: "How many matches share this place.",
        },
      },
      "search.replace.filePosition": {
        description:
          "Location of a match that is not a verse and has no section label: the " +
          "file's name and the cell's position in that file. Example: 'Notes · 4'.",
        placeholders: {
          fileName: "The file's display name. Not translated.",
          position: "1-based position of the cell in the file.",
        },
      },
      "search.replace.linePosition": {
        description:
          "Location of a match that has no verse, section, or file name: its " +
          "position in the file. Example: 'Line 4'.",
        placeholders: { position: "1-based position of the cell in the file." },
      },
      "search.replace.unnamedPlace": {
        description:
          "Location of a match when nothing readable is known about where it sits. " +
          "One short word. An id is never shown in its place.",
      },
      "search.replace.matchCount": {
        description:
          "Shown under a diff preview row only when a single cell contains more than " +
          "one match for the find term, so 'replacements' is always plural here — the " +
          "row is hidden entirely for a single match.",
        placeholders: { count: "How many times the find term occurs in this one cell." },
      },
      "search.replace.placeholder": {
        description:
          "Placeholder text on the 'replace with' text input in the full dialog's " +
          "Replace mode. Placeholder text only — see 'search.replace.ariaLabel' for the " +
          "accessible name.",
      },
      "search.replace.ariaLabel": {
        description:
          "Accessible name (aria-label) of the 'replace with' text input. Distinct key " +
          "from 'search.replace.placeholder' — the placeholder's trailing ellipsis must " +
          "not be read aloud as part of the field's name, and a translator must be able " +
          "to word the accessible name differently from the placeholder " +
          "(AQU-511 wave-3 finding 6).",
      },
      "search.find.matchCase": {
        description:
          "Tooltip and accessible name of the Aa toggle inside the find field. Pressed, " +
          "the search distinguishes capitals from lowercase. Keep it to a few words.",
        maxLength: 24,
      },
      "search.find.wholeWord": {
        description:
          "Tooltip and accessible name of the underlined ab toggle inside the find field. " +
          "Pressed, a hit must be a whole word, not part of a longer one.",
        maxLength: 24,
      },
      "search.find.useRegexp": {
        description:
          "Tooltip and accessible name of the * toggle inside the find field. Pressed, " +
          "the find text is read as a regular expression.",
        maxLength: 32,
      },
      "search.find.invalidRegexp": {
        description:
          "Error shown under the find field when Use regular expression is on and the " +
          "pattern cannot be compiled. One short sentence.",
      },
      "search.replace.preserveCase": {
        description:
          "Tooltip and accessible name of the AB toggle inside the replacement field. " +
          "Pressed, each replacement takes the capitalization of the text it replaces " +
          "(hello → world, Hello → World, HELLO → WORLD).",
        maxLength: 24,
      },
      "search.replace.clearsValidation": {
        description:
          "Honest-copy note under the replace input explaining that applying a replace " +
          "advances the cell's edit chain, so any prior validation is dropped and the " +
          "cell must be re-reviewed (AQU-286 — there is no 'retain validations' option).",
      },
      "search.replace.skippedNotice": {
        description:
          "Warning shown when a match could not be replaced because it spans an HTML tag " +
          "boundary (e.g. matching text that straddles '</b>').",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "search.replace.blockedNotice": {
        description:
          "Warning inside the Find & replace dialog, after replacing, when " +
          "some cells could not be changed because their stored InDesign " +
          "(IDML) layout no longer matches their own source paragraph, so a " +
          "replacement would break the layout. The other cells were replaced. " +
          "The rows are listed under this sentence. 'InDesign' is Adobe's " +
          "product name: keep it as is.",
        placeholders: {
          count:
            "How many cells could not be replaced; it also selects which plural form is used.",
        },
      },
      "search.replace.blockedRow": {
        description:
          "Label of one listed row that could not be replaced, as a button " +
          "that takes the reviewer to it. The number is the row's position in " +
          "its file, as the editor's left gutter numbers it. Keep it very short.",
        placeholders: {
          number: "The row's number in the file, already formatted. Never empty.",
        },
      },
      "search.replace.blockedRowAria": {
        description:
          "Accessible name of that same button, read by a screen reader " +
          "instead of the short visible label.",
        placeholders: {
          number: "The row's number in the file, already formatted. Never empty.",
        },
      },
      "search.replace.appliedResult": {
        description: "Success message after applying a replace that skipped nothing.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "search.replace.appliedResultWithSkipped": {
        description:
          "Success message after applying a replace that also skipped some HTML-boundary " +
          "matches.",
        placeholders: {
          count: "How many cells were changed. Selects the plural form.",
          skipped: "How many matches were skipped for spanning an HTML tag boundary.",
        },
      },
      "search.replace.affectedCount": {
        description:
          "Live count above the diff preview list of the cells matching the current " +
          "find/replace terms.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "search.replace.selectNone": {
        description:
          "Link-styled button above the diff preview list that deselects every row.",
      },
      "search.replace.cellListAriaLabel": {
        description:
          "Accessible name (aria-label) of the diff-preview list region, read once by a " +
          "screen reader before its rows.",
      },
      "search.replace.readOnlyTooltip": {
        description:
          "Tooltip on the disabled Replace button explaining WHY it's disabled, when the " +
          "user lacks contributor access to the files involved.",
      },
      "search.replace.notWiredTooltip": {
        description:
          "Tooltip on the disabled Replace button explaining WHY it's disabled, when the " +
          "host screen hasn't wired a handler for it (developer-facing edge case, but " +
          "still user-visible text if it somehow renders).",
      },
      "search.replace.applying": {
        description: "Replace button label while the replace operation is in flight.",
      },
      "search.replace.applyButtonCount": {
        description:
          "Replace button label once at least one cell is selected. The noun agrees " +
          "with the count: 'Replace 1 cell' or 'Replace N cells'.",
        placeholders: { count: "How many cells are selected to be replaced." },
      },
      "search.replace.applyButtonAll": {
        description:
          "Replace button label before any row is individually selected/deselected — " +
          "implies 'replace everything currently matched'.",
      },
      "search.replace.noSource": {
        description:
          "Shown in a replace-diff row when the matched target cell has no source text " +
          "to compare against, so the absence is visible instead of a blank gap.",
      },
      "search.replace.targetOnlyReason": {
        description:
          "Note in Replace mode explaining that replace changes the translation only, and " +
          "that each match shows the source text for review. Both and Source text are " +
          "unavailable in this mode, so the search reads the translation only. 'Translation' " +
          "and 'source text' are the Command-K dialog's words; the editor columns stay " +
          "Source and Target.",
      },
      "search.replace.cutNotice": {
        description:
          "Warning above the Replace button in the full dialog's Replace mode, when the " +
          "search matched more cells than the list holds (at most 500). It says, before " +
          "the user presses Replace, that the replace reaches only part of the matches " +
          "and how to reach the rest. 'Replace' here is the action of the button below " +
          "it, whose own label says how many cells it will change; 'cells' are the " +
          "translation cells of the project.",
        placeholders: {
          shown: "How many matching cells are in the list.",
          total: "How many cells match in all. Always larger than 'shown'.",
          remaining: "How many matching cells are not in the list: 'total' minus 'shown'.",
        },
      },
      "search.replace.cutNoticeUncounted": {
        description:
          "Same warning as 'search.replace.cutNotice' when the app knows more cells match " +
          "than the list holds but not how many.",
        placeholders: { shown: "How many matching cells are in the list." },
      },
      "search.replace.sourceMatchNotReplaced": {
        description:
          "Label on a source-text hit inside Replace mode, explaining that the row stays " +
          "visible for review and is not part of the replacement.",
      },
      "search.dialog.titlePassages": {
        description: "Full dialog's title when in parallel-passages mode (cross-project verse matching).",
      },
      "search.dialog.titleReplace": {
        description: "Full dialog's title when in Replace mode.",
      },
      "search.dialog.scopeFile": {
        description:
          "Human-readable scope description shown in the dialog title/footer when scoped " +
          "to a specific open file.",
        placeholders: { fileName: "The open file's display name. Not translated." },
      },
      "search.dialog.scopeCurrentFile": {
        description:
          "Fallback scope description used when scope is 'file' but no file name is " +
          "available yet.",
      },
      "search.dialog.scopeEntireProject": {
        description: "Scope description shown when searching the whole project.",
      },
      "search.dialog.placeholderPassages": {
        description:
          "Search-box placeholder in the full dialog's parallel-passages mode, which " +
          "searches across every project the user has access to, not just this one. " +
          "Placeholder text only — see 'search.dialog.ariaLabelPassages' for the " +
          "accessible name.",
      },
      "search.dialog.ariaLabelPassages": {
        description:
          "Accessible name (aria-label) of the same search box, in parallel-passages " +
          "mode. Distinct key from 'search.dialog.placeholderPassages' — the " +
          "placeholder's trailing ellipsis must not be read aloud as part of the field's " +
          "name (AQU-511 wave-3 finding 6).",
      },
      "search.dialog.placeholderScoped": {
        description:
          "Search-box placeholder in the full dialog's plain Search mode when scoped to " +
          "a file. The {scope} value is already-localized display text (e.g. the result " +
          "of resolving 'search.dialog.scopeFile' or 'search.dialog.scopeCurrentFile' and " +
          "lowercasing it), not raw data — a known composition limitation: the lowercase " +
          "operation is a no-op in scripts without case, but the sentence structure is " +
          "fixed English word order and cannot be reworded per locale. Placeholder text " +
          "only — see 'search.dialog.ariaLabelScoped' for the accessible name.",
        placeholders: { scope: "Already-localized, lowercased description of the search scope." },
      },
      "search.dialog.ariaLabelScoped": {
        description:
          "Accessible name (aria-label) of the same search box, when scoped to a file. " +
          "Distinct key from 'search.dialog.placeholderScoped' — the placeholder's " +
          "trailing ellipsis must not be read aloud as part of the field's name " +
          "(AQU-511 wave-3 finding 6). Same {scope} composition caveat.",
        placeholders: { scope: "Already-localized, lowercased description of the search scope." },
      },
      "search.dialog.placeholderReplaceProject": {
        description:
          "Find-box placeholder in the full dialog's Replace mode when scope is the " +
          "whole project. Placeholder text only — see " +
          "'search.dialog.ariaLabelReplaceProject' for the accessible name.",
      },
      "search.dialog.ariaLabelReplaceProject": {
        description:
          "Accessible name (aria-label) of the same find box, in Replace mode scoped to " +
          "the whole project. Distinct key from " +
          "'search.dialog.placeholderReplaceProject' — the placeholder's trailing " +
          "ellipsis must not be read aloud as part of the field's name " +
          "(AQU-511 wave-3 finding 6).",
      },
      "search.dialog.placeholderReplaceScoped": {
        description:
          "Find-box placeholder in the full dialog's Replace mode when scoped to a file. " +
          "Same composition caveat as 'search.dialog.placeholderScoped'. Placeholder " +
          "text only — see 'search.dialog.ariaLabelReplaceScoped' for the accessible " +
          "name.",
        placeholders: { scope: "Already-localized, lowercased description of the search scope." },
      },
      "search.dialog.ariaLabelReplaceScoped": {
        description:
          "Accessible name (aria-label) of the same find box, in Replace mode scoped to " +
          "a file. Distinct key from 'search.dialog.placeholderReplaceScoped' — the " +
          "placeholder's trailing ellipsis must not be read aloud as part of the field's " +
          "name (AQU-511 wave-3 finding 6). Same {scope} composition caveat.",
        placeholders: { scope: "Already-localized, lowercased description of the search scope." },
      },
      "search.dialog.controlsAriaLabel": {
        description:
          "Accessible name (aria-label) of the row of scope/mode/side toggles at the top " +
          "of the full dialog.",
      },
      "search.dialog.modeLabel": {
        description:
          "Accessible name (aria-label) of the Search/Passages/Replace mode tab group in " +
          "the full dialog.",
      },
      "search.dialog.contentSideLabel": {
        description:
          "Accessible name (aria-label) of the Both / Source text / Translation toggle in " +
          "the Command-K dialog. Stays visible in Replace mode so a reviewer can see why a " +
          "source-text match is listed and switch sides without the control disappearing. " +
          "These tab labels are dialog-only; the editor columns stay Source and Target.",
      },
      "search.side.both": {
        description: "Tab option: search both the source text and the translation.",
      },
      "search.side.sourceText": {
        description:
          "Tab, and the label above a hit, for the text being translated from, in the " +
          "Command-K dialog only. One or two words. Pairs with search.side.translation. " +
          "Does not rename the editor column, which stays editor.column.source ('Source').",
      },
      "search.side.translation": {
        description:
          "Tab, and the label above a hit, for the text being written, in the Command-K " +
          "dialog only. One word. Pairs with search.side.sourceText. Does not rename the " +
          "editor column, which stays editor.column.target ('Target').",
      },
      "search.dialog.openFileHint": {
        description:
          "Note shown under the search box when scope is 'file' but no file is open, " +
          "explaining why the File scope tab is disabled.",
      },
      "search.dialog.replaceSectionHeading": {
        description:
          "Small heading introducing the replace input/diff-preview block in the full " +
          "dialog's Replace mode, clarifying that replace only ever touches the translation.",
      },
      "search.dialog.idlePassages": {
        description:
          "Idle-state hint in the full dialog before any query is typed, when in " +
          "parallel-passages mode.",
      },
      "search.dialog.idleReplace": {
        description:
          "Idle-state hint in the full dialog before any query is typed, when in " +
          "Replace mode.",
      },
      "search.dialog.idleSearchFile": {
        description:
          "Idle-state hint in the full dialog before any query is typed, in plain Search " +
          "mode scoped to the currently open file.",
      },
      "search.dialog.idleSearchProject": {
        description:
          "Idle-state hint in the full dialog before any query is typed, in plain Search " +
          "mode scoped to the whole project.",
      },
      "search.dialog.noResultsFor": {
        description:
          "Lead-in phrase for the empty-results message in the full dialog. The UI " +
          "appends the literal search term afterward, wrapped in curly quotes and bold " +
          "(kept as fixed markup, not part of this string) and a trailing period.",
      },
      "search.expanded.header": {
        description:
          "Heading of the 'expand all results' view that opens in the main editor area, " +
          "listing every current search hit grouped by file.",
      },
      "search.expanded.forQuery": {
        description:
          "Whole sentence fragment shown next to the header when a query is active, " +
          "naming the active search term. Was previously a lead-in word ('for') glued " +
          "in JSX ahead of hardcoded curly quotes and the raw query, which froze English " +
          "word order and could not be reworded per locale (AQU-511 wave-3 finding 3). " +
          "Now one key: the translator places {query} anywhere in the sentence and " +
          "chooses their own quoting convention.",
        placeholders: {
          query: "The user's literal search term, verbatim. Not translated.",
        },
      },
      "search.expanded.fileCount": {
        description:
          "Part of the results-view header summary: how many files the hits span. Its " +
          "already-resolved (and already-pluralized) text is passed as the {files} " +
          "placeholder of 'search.expanded.summary'.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "search.expanded.summary": {
        description:
          "Results-view header summary combining the result count and file count into " +
          "one sentence ('2 results in 1 file'). Was previously three separate translated " +
          "fragments concatenated in fixed JSX order (result count, then a bare 'in' " +
          "joiner key, then file count), which could not be reordered per locale " +
          "(AQU-511 wave-3 finding 3). Now one key: {results} and {files} arrive already " +
          "localized and pluralized, and the translator places them (and any joining " +
          "word) in whatever order their language needs.",
        placeholders: {
          results: "Already-localized, already-pluralized result count, e.g. '2 results'.",
          files: "Already-localized, already-pluralized file count, e.g. '1 file'.",
        },
      },
      "search.expanded.close": {
        description:
          "Accessible name (aria-label) of the close (X) button on the expanded results " +
          "view.",
      },
      "search.examples.usedForDraft": {
        description: "Button opening the source and translation examples sent to the model for this draft.",
        placeholders: { count: "Number of saved example pairs." },
      },
      "search.examples.count": {
        description:
          "Trigger button in the translation-memory examples popover, counting the example " +
          "pairs it holds.",
        placeholders: {
          count:
            "The number the sentence counts; it also selects which plural form is used.",
        },
      },
      "search.examples.popoverAriaLabel": {
        description:
          "Accessible name (aria-label) of the examples popover content region, read " +
          "once by a screen reader before its example pairs.",
      },
      "search.examples.matchPercent": {
        description:
          "Badge on an example row giving how similar its source is to the cell being " +
          "translated, the way a TMS tool labels a fuzzy match. Sits in a narrow badge " +
          "beside the row, so keep it to the number plus one short word.",
        maxLength: 16,
        placeholders: {
          percent:
            "Whole-number similarity between 75 and 99, already computed; no percent sign.",
        },
      },
      "search.examples.exactMatch": {
        description:
          "Badge on an example row whose source is identical to the cell being " +
          "translated — the row that offers the one-click Insert. Written as its own " +
          "key rather than 100 through {percent} so a locale can word an exact match " +
          "differently from a partial one.",
        maxLength: 16,
      },
      "search.examples.looseLabel": {
        description:
          "Badge on an example row too dissimilar to carry a percentage (below 75%). " +
          "Names what the row still is — a translated pair worth reading — rather than " +
          "advertising a number that would imply false precision.",
        maxLength: 16,
      },
      "search.examples.insert": {
        description:
          "Visible label of the button that puts an exact match's existing translation " +
          "into the target editor for the translator to keep or edit. One word.",
        maxLength: 12,
      },
      "search.examples.insertAriaLabel": {
        description:
          "Accessible name (aria-label) of the Insert button, longer than its visible " +
          "one-word label because it must say on its own what gets inserted where.",
      },
      "search.examples.originTranslationMemory": {
        description:
          "Origin line on an example row that came from an imported translation-memory " +
          "(TMX) file rather than from the project's own translated cells. 'TM' is the " +
          "translators' own abbreviation and is normally left as-is.",
        placeholders: {
          fileName: "Name of the imported TMX file, as shown in the file list.",
        },
      },
      "search.examples.originFile": {
        description:
          "Origin line on an example row that came from a file in this project. Just " +
          "the file name in the base locale; the key exists so a locale can wrap it " +
          "(e.g. 'from {fileName}') if a bare name reads wrong.",
        placeholders: {
          fileName: "Name of the project file the example pair lives in.",
        },
      },
      "search.examples.diffAddedAriaLabel": {
        description:
          "Accessible name (aria-label) on the highlighted words of a match's source " +
          "that the cell being translated does not have. Read by a screen reader in " +
          "place of the visual highlight, so it must say which side the words are on.",
      },
      "search.examples.diffRemovedAriaLabel": {
        description:
          "Accessible name (aria-label) on the struck-through words shown inside a " +
          "match's source that belong to the cell being translated and are missing " +
          "from the match.",
      },
    },
  },
  surfaces: [
    {
      id: "search",
      title: "Search dock panel",
      route: "/project/:projectId",
      notes:
        "Left-dock search panel open with a query entered so results, the mode " +
        "switcher, and the scope toggle are all visible at once.",
    },
  ],
})
