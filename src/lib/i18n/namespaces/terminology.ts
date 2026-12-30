import { defineNamespace, plural } from "./types"

/**
 * `terminology` namespace — termbase / glossary / translation-memory chrome
 * (AQU-832, WS-16).
 *
 * Every key here MUST stay prefixed `terminology.` — the namespace's name is
 * derived from its first key, not from the filename.
 *
 * The chrome/content line (see docs/swarm/ORCHESTRATION.md for the area brief):
 * NEVER key a user's own source term, rendering, definition, note, example
 * sentence, or anything an LLM extracted from the user's documents — those are
 * interpolated as `{placeholder}` values, verbatim, into the sentences below.
 * Every label, column header, empty state, status word, and action around them
 * IS keyed.
 *
 * `terminology.status.*` consolidates what used to be six independently
 * hand-copied `Record<RenderingStatus, string>` maps (GlossaryRow,
 * TerminologyTermDetail, TerminologyMergeDialog, TerminologyReviewQueue,
 * EquivalentsPanel, TermLookupPopover) — one of which (TermLookupPopover) had
 * drifted to "avoid" for forbidden while the other five said "forbidden".
 * Consolidated to "forbidden" (the 5-of-6 majority, and the same word the
 * underlying `RenderingStatus` machine id already uses). The single source of
 * truth for resolving a status to its key is `renderingStatusLabelKey()` in
 * `src/lib/terminology/types.ts` — mirrors the `roleNameKey()` pattern in
 * `src/lib/frontier/roles.ts`: the machine id (`RenderingStatus` itself) is
 * NEVER translated directly since rule-compilation and sorting compare against
 * it; only the resolved label passed through `t()` is.
 */
export const terminology = defineNamespace({
  keys: {
    // ── Rendering-status vocabulary (shared across 6 components) ───────────
    "terminology.status.preferred": "required",
    "terminology.status.admitted": "alternate",
    "terminology.status.forbidden": "forbidden",

    // ── Shared vocabulary reused across 2+ components ───────────────────────
    "terminology.common.noRenderings": "no renderings",
    "terminology.common.columnVerdict": "Verdict",
    "terminology.common.statusApproved": "approved",
    "terminology.common.statusSuggested": "suggested",
    "terminology.common.statusOld": "old",
    "terminology.common.occurrenceCount": plural({
      one: "{count} occurrence",
      other: "{count} occurrences",
    }),

    // ── GlossaryEditor.tsx ───────────────────────────────────────────────────
    "terminology.editor.loadingGlossary": "Loading terminology",
    "terminology.editor.loadingTermDetails": "Loading term details",
    "terminology.editor.errorRequiresProjectLead":
      "Requires the Project Lead role or higher to manage the terminology.",
    "terminology.editor.errorConflict":
      "The terminology changed elsewhere. Review the latest terms and try again.",
    "terminology.editor.errorOffline": "Terminology changes will sync when you reconnect.",
    "terminology.editor.errorBlocked": "Your role cannot change the terminology.",
    "terminology.editor.errorSourceAndRenderingRequired":
      "A source term and rendering are required before the term can be approved.",
    "terminology.editor.errorImportFailed": "Import failed",
    "terminology.editor.importNothingNew": "Every term in this file is already in the list, so nothing was added.",
    "terminology.editor.importAdded": plural({
      one: "{count} term added.",
      other: "{count} terms added.",
    }),
    "terminology.editor.importAlreadyListed": plural({
      one: "{count} term in the file was already in the list.",
      other: "{count} terms in the file were already in the list.",
    }),
    "terminology.editor.findingTerms": "Finding terms…",
    "terminology.editor.suggestTerms": "Suggest terms",
    "terminology.editor.exportCsv": "Export CSV",
    "terminology.editor.exportTbx": "Export TBX",
    "terminology.editor.backToGlossary": "Back to terminology",
    "terminology.editor.addTerm": "Add term",
    "terminology.editor.addTermDescription":
      "Create a source term and its preferred rendering for this project terminology.",
    // AQU-872: the same form, seen by someone who may suggest a term but not
    // approve one. Mirrors `terminology.addConcept.approveNoPermissionHint` on
    // the in-editor popover, which has said this since AQU-1006.
    "terminology.editor.addTermSuggestionDescription":
      "Saved as a suggestion for review. Suggestions are not checked against translations until someone with term base permission approves them.",
    "terminology.editor.sourceTermLabel": "Source term",
    "terminology.editor.sourceTermPlaceholder": "New source term…",
    "terminology.editor.renderingLabel": "Rendering",
    "terminology.editor.checkingTerminology": "Checking terminology…",
    "terminology.editor.noTermsYet":
      "No terms yet. Add one with “Add term”, or use “Suggest terms”.",
    // AQU-1340: a FAILED termbase read must never borrow the empty state above.
    // "No terms yet" told users their glossary had been deleted when the read
    // had merely failed, and the reasonable response — re-importing the CSV —
    // doubles every term once the read recovers.
    "terminology.editor.loadFailedTitle": "Couldn’t load terms",
    "terminology.editor.loadFailedDetail":
      "The term base could not be read, so no terms are shown. Nothing has been deleted — retry once the connection recovers.",
    "terminology.editor.loadFailedDisabledTooltip":
      "Terms cannot be added or imported until the term base loads.",
    "terminology.editor.refreshFailedNotice":
      "Showing the terms last loaded — the most recent read failed.",
    "terminology.editor.showArchived": plural({
      one: "Show archived ({count})",
      other: "Show archived ({count})",
    }),
    "terminology.editor.hideArchived": "Hide archived",

    // ── GlossaryRow.tsx ──────────────────────────────────────────────────────
    "terminology.row.notesAria": "Notes for {term}",
    "terminology.row.notesPlaceholder": "Contextual notes for translators",
    "terminology.row.sourceTermPlaceholder": "(source term)",
    "terminology.row.addRenderingPlaceholder": "(add rendering)",
    "terminology.row.renderingTextAria": "Rendering {position} text",
    "terminology.row.renderingStatusAria": "Rendering {position} status",
    "terminology.row.removeRenderingAria": "Remove rendering {position}",
    "terminology.row.collapseRenderingsAria": "Collapse renderings",
    "terminology.row.expandRenderingsAria": "Expand renderings",
    "terminology.row.openDetailsAria": "Open details for {term}",
    "terminology.row.acceptTermAria": "Approve term",
    "terminology.row.dismissTermAria": "Dismiss term",
    "terminology.row.archiveTermAria": "Archive term",
    "terminology.row.restoreTermAria": "Restore term",
    "terminology.row.noRenderingsYet": "No renderings yet.",
    "terminology.row.addRendering": "Add rendering",

    // ── LivingMemoryPage.tsx ─────────────────────────────────────────────────
    "terminology.livingMemory.title": "Living Memory",
    "terminology.livingMemory.introText":
      "Your team's encoded voice and standards — the project context the AI draws on " +
      "for every new draft. It grows with each validation, correction, and instruction " +
      "your team adds.",
    "terminology.livingMemory.loadingValidatedTranslations": "Loading validated translations",
    "terminology.livingMemory.noValidatedTranslationsAria": "No validated translations",
    "terminology.livingMemory.noValidatedTranslationsTitle": "No validated translations yet",
    "terminology.livingMemory.noValidatedTranslationsDescription":
      "When translators and reviewers reach the required validation threshold on a cell, " +
      "that source → target pair appears here. The AI draws on these pairs in every " +
      "subsequent draft.",
    "terminology.livingMemory.referenceAria": "Reference: {reference}",
    "terminology.livingMemory.translationAria": "Translation",
    "terminology.livingMemory.validatedByAria": "Validated by: {validators}",
    "terminology.livingMemory.offlineTooltip": "You are offline. Reconnect to edit.",
    "terminology.livingMemory.maintainerRequiredTooltip":
      "Editing requires the Maintainer role or above.",
    "terminology.livingMemory.contributorRequiredTooltip":
      "This requires the Contributor role or above.",
    "terminology.livingMemory.projectLeadRequiredTooltip":
      "This requires the Project Lead role or above.",
    "terminology.livingMemory.loadingCountAria": "Loading count",
    "terminology.livingMemory.laneSwitchesEditor": "Also switches the editor.",
    "terminology.livingMemory.validatedCount": plural({
      one: "{count} validated",
      other: "{count} validated",
    }),
    "terminology.livingMemory.goToTerminologyAria": "Go to Terminology page",
    "terminology.livingMemory.loadErrorPrefix": "Couldn't load the complete project memory: {message}",
    "terminology.livingMemory.instructionsTitle": "Instructions",
    "terminology.livingMemory.recentExamplesTitle": "Recent examples",
    "terminology.livingMemory.recentExamplesDescription":
      "Human-validated source → target pairs the AI uses as reference examples. These are the translations your team has agreed on.",
    // Settings-style IA (index → detail): section rows + pane chrome. Reused
    // keys (no duplicates added): the instructions section title is
    // instructionsTitle above, `knowledge` reuses knowledgeBase.title/
    // .description, `examples` reuses recentExamplesDescription, the quality
    // rule-count hint reuses rules.checkDrawer.scopeRules, the save status
    // reuses common.saving / common.saved, and the instructions pane's
    // interview button reuses agent.brief.helpMeWrite.
    // AQU-2342: the ONE place the team writes how the AI should translate the
    // project — every drafting path reads it. The sentence is both the index
    // row's description and the pane's lead sentence under its heading.
    "terminology.livingMemory.section.instructions.description":
      "How the AI should translate this project. Every AI draft reads this — the " +
      "editor, Autopilot and the agent.",
    "terminology.livingMemory.instructions.placeholder":
      "For example: Plain, everyday language for young adults. Keep names as they " +
      "appear in the 1999 Bible. Prefer short sentences.",
    "terminology.livingMemory.instructions.charCount": "{count} / {max} characters",
    "terminology.livingMemory.instructions.saveFailed":
      "Couldn't save. Your text is kept here — keep typing to try again.",
    "terminology.livingMemory.instructions.notWritten": "Not written yet",
    "terminology.livingMemory.instructions.conflict":
      "Someone else changed the instructions while you were editing — for example, an answer to an " +
      "Autopilot question was added. Your text is still here and has not been saved.",
    "terminology.livingMemory.instructions.loadLatest": "Load latest",
    "terminology.livingMemory.instructions.overwrite": "Save mine anyway",
    "terminology.livingMemory.instructions.notSavedOnLeave":
      "Your last change to the instructions was not saved: someone else changed them first.",
    "terminology.livingMemory.instructions.helpTitle": "Help writing the instructions",
    "terminology.livingMemory.instructions.helpFinish": "Add to instructions",
    // AQU-2342: the index is the four things the AI is given, plus the
    // team's source documents (which drafts quote only when the project says so).
    "terminology.livingMemory.section.terminology.description":
      "Key terms and their agreed renderings. Each AI draft is given the terms that appear in " +
      "the line it translates.",
    "terminology.livingMemory.section.checks.title": "Checks",
    "terminology.livingMemory.section.checks.description":
      "What every AI draft is checked against after it is written. The drafting prompt names them too.",
    "terminology.livingMemory.section.knowledge.title": "Source documents",
    "terminology.livingMemory.section.knowledge.description":
      "Style guides, background and other reference documents. The agent can search them, " +
      "style rules can be drawn from them, and AI drafts can use them if you turn that on.",
    "terminology.livingMemory.knowledge.useInDraftingLabel": "Use these documents in AI drafts",
    "terminology.livingMemory.knowledge.useInDraftingDescription":
      "Each AI draft is given passages from these documents that share words with the text it translates.",
    "terminology.livingMemory.section.examples.title": "Examples",

    // ── Style-rule library + applicability (quality pane, AQU-934) ───────────
    // Reused keys (no duplicates added): agent.approve / agent.reject for the
    // candidate verdicts (the same human-gate act as every other agent review
    // queue), common.edit / common.save / common.cancel / common.add /
    // common.close for generic actions, common.file for the `file` target type,
    // rules.editor.severityLabel + rules.severity.major/minor for severity, and
    // rules.surface.enabledLabel for the enabled toggle.
    "terminology.livingMemory.styleRules.loadError":
      "Couldn't load the style-rule library: {message}",
    "terminology.livingMemory.styleRules.candidates.heading": "Proposed rules",
    "terminology.livingMemory.styleRules.candidates.pendingCount": plural({
      one: "{count} awaiting review",
      other: "{count} awaiting review",
    }),
    "terminology.livingMemory.styleRules.candidates.empty": "Nothing is waiting for review.",
    // AQU-2366: the batched review queue. "Show {count} more" reuses the shared
    // common.listShowMore of the capped-list trio rather than adding a twin.
    "terminology.livingMemory.styleRules.candidates.dismissRest": plural({
      one: "Dismiss the remaining {count}",
      other: "Dismiss the remaining {count}",
    }),
    "terminology.livingMemory.styleRules.candidates.dismissedNotice": plural({
      one: "{count} proposed rule dismissed",
      other: "{count} proposed rules dismissed",
    }),
    "terminology.livingMemory.styleRules.candidates.undoDismiss": "Undo",
    "terminology.livingMemory.styleRules.candidates.citation": "Extracted from {doc}",
    "terminology.livingMemory.styleRules.candidates.editTitle": "Edit proposed rule",
    "terminology.livingMemory.styleRules.candidates.editDescription":
      "Reword or reclassify the rule before deciding on it. Saving an edit does not " +
      "approve it.",
    "terminology.livingMemory.styleRules.field.instruction": "Instruction",
    "terminology.livingMemory.styleRules.field.instructionPlaceholder":
      "Say what the translator must do…",
    "terminology.livingMemory.styleRules.field.category": "Category",
    "terminology.livingMemory.styleRules.field.conditions": "Conditions",
    "terminology.livingMemory.styleRules.field.conditionsPlaceholder":
      "When it applies, e.g. only in direct speech",
    "terminology.livingMemory.styleRules.category.terminology": "Terminology rules",
    "terminology.livingMemory.styleRules.category.register": "Register rules",
    "terminology.livingMemory.styleRules.category.formatting": "Formatting rules",
    "terminology.livingMemory.styleRules.category.grammar": "Grammar rules",
    "terminology.livingMemory.styleRules.category.orthography": "Orthography rules",
    "terminology.livingMemory.styleRules.category.style": "General style rules",
    "terminology.livingMemory.styleRules.category.other": "Other rules",
    "terminology.livingMemory.styleRules.scope.global": "Project-wide",
    "terminology.livingMemory.styleRules.scope.genre": "Genre",
    "terminology.livingMemory.styleRules.scope.document": "Document",
    "terminology.livingMemory.styleRules.scope.section": "Chapter or section",
    "terminology.livingMemory.styleRules.scope.passage": "Verse range",
    "terminology.livingMemory.styleRules.scope.segment": "Segment",
    "terminology.livingMemory.styleRules.target.book": "Scripture book",
    "terminology.livingMemory.styleRules.relationship.applies": "Applies",
    "terminology.livingMemory.styleRules.relationship.likelyApplies": "Likely applies",
    "terminology.livingMemory.styleRules.relationship.excluded": "Excluded",
    "terminology.livingMemory.styleRules.assignedBy.human": "Set by a person",
    "terminology.livingMemory.styleRules.assignedBy.model": "Suggested by AI",
    "terminology.livingMemory.styleRules.assignedBy.inherited": "Inherited",
    "terminology.livingMemory.styleRules.library.applicability": "Where it applies",
    "terminology.livingMemory.styleRules.applicability.title": "Where this rule applies",
    "terminology.livingMemory.styleRules.applicability.empty":
      "This rule has no targets yet, so only project-wide rules stay active.",
    "terminology.livingMemory.styleRules.applicability.removeAria": "Remove this target",
    "terminology.livingMemory.styleRules.applicability.typeLabel": "Target type",
    "terminology.livingMemory.styleRules.applicability.valueLabel": "Target value",
    "terminology.livingMemory.styleRules.applicability.relationshipLabel": "Relationship",
    "terminology.livingMemory.styleRules.applicability.hint.genre":
      "A genre name, for example: poetry",
    "terminology.livingMemory.styleRules.applicability.hint.book":
      "A three-letter USFM book code, for example: PSA",
    "terminology.livingMemory.styleRules.applicability.hint.file":
      "A file ID from this project's file list",
    "terminology.livingMemory.styleRules.applicability.hint.section":
      "A chapter label, for example: PSA 23",
    "terminology.livingMemory.styleRules.applicability.hint.passage":
      "A verse range inside one chapter, for example: LUK 1:1-4",
    "terminology.livingMemory.styleRules.applicability.hint.segment":
      "A single segment (cell) ID",
    "terminology.livingMemory.styleRules.extract.title": "Extract style rules",
    "terminology.livingMemory.styleRules.extract.description":
      "Read one knowledge-base document section by section and propose the rules it " +
      "states. Nothing reaches a draft until you approve it.",
    "terminology.livingMemory.styleRules.extract.docLabel": "Knowledge document",
    "terminology.livingMemory.styleRules.extract.noDocs":
      "No indexed knowledge documents yet. Upload one from the Knowledge base section first.",
    "terminology.livingMemory.styleRules.extract.start": "Start extraction",
    "terminology.livingMemory.styleRules.extract.progress": "Section {current} of {total}",
    "terminology.livingMemory.styleRules.extract.found": plural({
      one: "{count} rule found",
      other: "{count} rules found",
    }),
    "terminology.livingMemory.styleRules.extract.saved": plural({
      one: "Added {count} proposed rule.",
      other: "Added {count} proposed rules.",
    }),
    "terminology.livingMemory.styleRules.extract.none": "That document produced no rules.",
    "terminology.livingMemory.styleRules.extract.needsModel":
      "Set up an AI model for this project before extracting rules.",
    "terminology.livingMemory.styleRules.extract.failed": "Extraction stopped: {message}",

    // ── Applicability refinement (quality pane, AQU-934 phase 3c) ───────────
    // Reused keys (no duplicates added): styleRules.relationship.applies /
    // .excluded head the two proposal groups, styleRules.scope.* +
    // styleRules.target.book + common.file name each proposed target's type
    // (the same vocabulary the manual applicability editor uses), common.cancel
    // stops a run, common.discard drops the proposals, and common.selectAll /
    // common.clear drive the bulk selection.
    "terminology.livingMemory.styleRules.refine.button": "Refine",
    "terminology.livingMemory.styleRules.refine.title": "Refine where this rule applies",
    "terminology.livingMemory.styleRules.refine.description":
      "Read the segments in one scope and propose the targets this rule really governs, " +
      "grouped as broadly as the evidence allows. Nothing is saved until you confirm it.",
    "terminology.livingMemory.styleRules.refine.scopeLabel": "Segments to inspect",
    "terminology.livingMemory.styleRules.refine.scopeProject": "All documents",
    "terminology.livingMemory.styleRules.refine.start": "Start inspection",
    "terminology.livingMemory.styleRules.refine.progress": "Segment {current} of {total}",
    "terminology.livingMemory.styleRules.refine.matched": plural({
      one: "{count} match so far",
      other: "{count} matches so far",
    }),
    "terminology.livingMemory.styleRules.refine.truncated":
      "Only the first {count} segments of this scope were inspected.",
    "terminology.livingMemory.styleRules.refine.needsModel":
      "Set up an AI model for this project before inspecting segments.",
    "terminology.livingMemory.styleRules.refine.none":
      "Nothing new to propose — the rule already reaches these segments the way they read.",
    "terminology.livingMemory.styleRules.refine.failed": "Inspection stopped: {message}",
    "terminology.livingMemory.styleRules.refine.coverage": plural({
      one: "{count} segment",
      other: "{count} segments",
    }),
    "terminology.livingMemory.styleRules.refine.confidence": "{percent} confident",
    "terminology.livingMemory.styleRules.refine.includeAria": "Include {target}",
    "terminology.livingMemory.styleRules.refine.confirm": plural({
      one: "Confirm {count} target",
      other: "Confirm {count} targets",
    }),

    // ── Document genres (quality pane, AQU-934 phase 3b) ────────────────────
    // Reused keys (no duplicates added): styleRules.assignedBy.human labels a
    // genre a person set (same "how did this value get here" vocabulary as the
    // applicability rows), common.save confirms suggestions, common.discard
    // drops them, and common.reset clears one assignment back to derived.
    "terminology.livingMemory.genres.title": "Document genres",
    "terminology.livingMemory.genres.description":
      "A document's genre decides which genre-scoped style rules reach its passages. " +
      "Scripture books start from their book code; assign a genre to override that, or " +
      "to give any other document one.",
    "terminology.livingMemory.genres.empty": "No documents in this project yet.",
    "terminology.livingMemory.genres.derived": "From the book",
    "terminology.livingMemory.genres.unclassified": "Unclassified",
    "terminology.livingMemory.genres.pickerAria": "Genre for {file}",
    "terminology.livingMemory.genres.resetAria": "Clear the genre assigned to {file}",
    "terminology.livingMemory.genres.suggestButton": "Suggest genres",
    "terminology.livingMemory.genres.suggesting": "Classifying documents…",
    "terminology.livingMemory.genres.suggestHeading": "Suggested genres",
    "terminology.livingMemory.genres.suggestHint":
      "Nothing is saved until you confirm these.",
    "terminology.livingMemory.genres.suggestNone":
      "No genres suggested. Assign them by hand instead.",
    "terminology.livingMemory.genres.suggestNeedsModel":
      "Set up an AI model for this project before suggesting genres.",
    "terminology.livingMemory.genres.suggestFailed": "Couldn't suggest genres: {message}",
    "terminology.livingMemory.genres.name.law": "Law",
    "terminology.livingMemory.genres.name.history": "Historical narrative",
    "terminology.livingMemory.genres.name.wisdom": "Wisdom",
    "terminology.livingMemory.genres.name.poetry": "Poetry",
    "terminology.livingMemory.genres.name.prophecy": "Prophecy",
    "terminology.livingMemory.genres.name.gospel": "Gospel",
    "terminology.livingMemory.genres.name.epistle": "Epistle",
    "terminology.livingMemory.genres.name.apocalyptic": "Apocalyptic",
    "terminology.livingMemory.genres.name.narrative": "Narrative",
    "terminology.livingMemory.genres.name.teaching": "Teaching",
    "terminology.livingMemory.genres.name.dialogue": "Dialogue",
    "terminology.livingMemory.genres.name.reference": "Reference",

    // ── TerminologyTermDetail.tsx ────────────────────────────────────────────
    "terminology.termDetail.closeAria": "Close detail",
    "terminology.termDetail.verdictNa": "n/a",
    "terminology.termDetail.verdictEnforced": "enforced",
    "terminology.termDetail.verdictInfringed": "infringed",
    "terminology.termDetail.noOccurrences": "No occurrences of this term in the project.",
    "terminology.termDetail.loadMore": "Load more occurrences",
    "terminology.termDetail.atLeastCount": "At least {count} occurrences",
    "terminology.termDetail.scanSuggestions": "Look through the project for suggested renderings",
    "terminology.termDetail.columnRef": "Ref",
    "terminology.termDetail.loadingExamples": "Loading examples…",
    "terminology.termDetail.addRenderingPlaceholder": "Add rendering…",
    "terminology.termDetail.addRenderingAria": "Add a rendering to this term",
    "terminology.termDetail.addRenderingButton": "Add",
    "terminology.termDetail.renderingEditHint":
      "Click a rendering to switch between required, alternate, and forbidden, or remove it.",
    "terminology.termDetail.cycleStatusTitle": "Change status",
    "terminology.termDetail.cycleStatusAria":
      "{rendering} is {status} — change status",
    "terminology.termDetail.removeRenderingAria": "Remove rendering {rendering}",
    "terminology.termDetail.goToCellAria": "Go to {ref}",
    "terminology.termDetail.enforcedCount": plural({
      one: "{count} enforced",
      other: "{count} enforced",
    }),
    "terminology.termDetail.infringedCount": plural({
      one: "{count} infringed",
      other: "{count} infringed",
    }),

    // ── TerminologyMergeDialog.tsx ───────────────────────────────────────────
    "terminology.mergeDialog.title": "Merge duplicate concepts",
    "terminology.mergeDialog.selectDescription":
      "Select 2 or more concepts to merge. The first selected concept becomes the survivor and keeps its ID. All renderings are combined.",
    "terminology.mergeDialog.survivorBadge": "survivor",
    "terminology.mergeDialog.mergeFailed": "Merge failed",
    "terminology.mergeDialog.previewMergeButton": "Preview merge",
    "terminology.mergeDialog.previewDescription":
      "Review the merged concept before confirming. The other concepts will be removed permanently.",
    "terminology.mergeDialog.survivorLabel": "Survivor (keeps ID)",
    "terminology.mergeDialog.mergedRenderingsLabel": "Merged renderings",
    "terminology.mergeDialog.combinedNotesLabel": "Combined notes",
    "terminology.mergeDialog.conceptsToRemoveLabel": "Concepts to remove",
    "terminology.mergeDialog.merging": "Merging…",
    "terminology.mergeDialog.confirmMerge": "Confirm merge",

    // ── EquivalentsPanel.tsx ─────────────────────────────────────────────────
    "terminology.equivalents.promoteButton": "Add",
    "terminology.equivalents.approvedHeading": "Approved translations",
    "terminology.equivalents.noManagedRenderings": "No approved translations yet for “{term}”.",
    "terminology.equivalents.suggestedHeading": "Suggested translations",
    "terminology.equivalents.suggestedSubtitle":
      "Based on translated examples in this project",
    "terminology.equivalents.noPredicted":
      "There are not enough translated examples to suggest a translation yet.",
    "terminology.equivalents.confidence": "{confidence} confidence",

    // ── TermLookupPopover.tsx ────────────────────────────────────────────────
    "terminology.lookup.applyAria": "Apply rendering: {rendering}",
    "terminology.lookup.applyButton": "Apply",
    "terminology.lookup.tooltipAria": 'Terminology lookup for "{term}"',

    // ── TerminologyViolationsInbox.tsx ───────────────────────────────────────
    "terminology.violations.title": "Violations",
    "terminology.violations.summary": plural(
      {
        one: "{total} across {count} concept",
        other: "{total} across {count} concepts",
      },
    ),
    "terminology.violations.description":
      "Terminology violations for this project, grouped by concept. Missing: the source has the concept, but the translation has no approved rendering. Forbidden: a forbidden rendering appears in the translation.",
    "terminology.violations.truncated":
      "This list stopped before the end of the project.",
    "terminology.editor.suggestFailed": "Could not look through the project. Try again.",
    "terminology.violations.emptyTitle": "No terminology violations",
    "terminology.violations.emptyDescriptionPre": "Only",
    "terminology.violations.emptyDescriptionPost":
      "concepts with renderings are enforced — set a concept's status to approved to " +
      "start checking.",
    "terminology.violations.kindMissing": "missing",
    "terminology.violations.unnamedCell": "Untitled cell",
    "terminology.violations.inFile": "In {file}",
    "terminology.violations.missingCount": plural({
      one: "{count} missing",
      other: "{count} missing",
    }),
    "terminology.violations.forbiddenCount": plural({
      one: "{count} forbidden",
      other: "{count} forbidden",
    }),

    // ── CellTranscribeBadge.tsx — the one survivor of the retired
    // CandidateTermsPanel.tsx's own keys ─────────────────────────────────────
    "terminology.candidates.ngramLength": plural({
      one: "{count} word",
      other: "{count} words",
    }),

    // ── ProjectSettings/TermbaseSharingSection.tsx ───────────────────────────
    "terminology.sharing.title": "Term base sharing",
    "terminology.sharing.notOrgOwnedDescription":
      "Term base sharing is available for org-owned projects only. Move this project " +
      "into an organization to publish or subscribe to shared term bases.",
    "terminology.sharing.publishLabel": "Publish this term base to the org",
    "terminology.sharing.publishDescription":
      "Lets other projects in your organization subscribe to this project's approved " +
      "terms.",
    "terminology.sharing.publishAria": "Publish term base to org",
    "terminology.sharing.needsMaintainer":
      "Maintainer (or higher) on an org-owned project is required to manage term base " +
      "sharing.",
    "terminology.sharing.subscribedLabel": "Subscribed term bases",
    "terminology.sharing.subscribedHint": "(drag to reorder — top has highest priority)",
    "terminology.sharing.loadingSubscriptions": "Loading subscriptions…",
    "terminology.sharing.noneSubscribed": "Not subscribed to any term bases yet.",
    "terminology.sharing.upstreamUnpublished": "no longer published",
    "terminology.sharing.unsubscribeAria": "Unsubscribe from {name}",
    "terminology.sharing.availableLabel": "Available in your org",
    "terminology.sharing.noneAvailable": "No other published term bases in your organization.",
    "terminology.sharing.subscribeButton": "Subscribe",

    // ── src/lib/terminology/compile.ts (rule-engine frame text) ──────────────
    "terminology.compile.ruleName": "Term: {term}",
    "terminology.compile.ruleNameForbidden": "Term: {term} — forbidden rendering",
    "terminology.compile.approvedRequired":
      'Each "{term}" in the source needs an approved rendering ({renderings})',
    "terminology.compile.forbiddenRendering":
      '"{rendering}" is a forbidden rendering for "{term}"',

    // ── src/lib/terminology/store.ts (mergeConcepts invariant guards) ────────
    "terminology.store.mergeMinConcepts": "Merging requires at least 2 concepts.",
    "terminology.store.survivorNotInMergeIds": "The survivor concept must be one of the concepts being merged.",
    "terminology.store.conceptNotFound": "Concept {id} not found.",

    // ── AddConceptDialog.tsx ("Add to terminology" popover) ────────────────
    "terminology.addConcept.title": "Add to terminology",
    "terminology.addConcept.description":
      "Creates an entry from this source term. Add a rendering now, or later " +
      "from the Terminology page.",
    "terminology.addConcept.sourceTermPlaceholder": "Source term…",
    "terminology.addConcept.sourceTermAriaLabel": "Source term for new concept",
    "terminology.addConcept.createDraftAriaLabel": "Add term",
    "terminology.addConcept.renderingPlaceholder": "Optional rendering",
    "terminology.addConcept.renderingAriaLabel": "Rendering for new concept",
    "terminology.addConcept.approveLabel": "Approve now (enforce this term)",
    "terminology.addConcept.approveEnforcedHint":
      "This term will be checked against every translation right away.",
    "terminology.addConcept.approveSuggestionHint":
      "Saved as a suggestion for review. Suggestions are not checked until approved.",
    "terminology.addConcept.approveNoPermissionHint":
      "Saved as a suggestion — approving terms needs a higher role on this project.",
    "terminology.addConcept.noRenderingNotEnforcedHint":
      "Add a rendering to enforce this term — without one there is nothing to check for.",
    "terminology.addConcept.savingToast": "Saving term…",
    "terminology.addConcept.savedToast": "Added “{term}”",
    "terminology.addConcept.viewEntry": "View entry",
    "terminology.addConcept.saveFailed": "Couldn't save this term.",

    // ── MatchOptionsFields.tsx / DiscoveredFormsChips.tsx (shared matching-
    // options UI, reused by AddConceptDialog and the term detail page) ─────
    "terminology.match.wildcardHint": "Use * for endings that change, e.g. grac*",
    "terminology.match.previewCount": plural({
      one: "Matches {count} place in this file",
      other: "Matches {count} places in this file",
    }),
    "terminology.match.formsLabel": "Forms",
    "terminology.match.formsEmpty": "No matches yet",
    "terminology.match.moreForms": "+{count} more",
    "terminology.match.excludeForm": "Exclude {form}",
    "terminology.match.includeForm": "Include {form}",
    "terminology.match.optionsLabel": "Matching options",
    "terminology.match.foldMarks": "Ignore vowel marks and accents",
    "terminology.match.affixes": "Allow prefixes and suffixes",
    "terminology.match.caseSensitive": "Match case",
    "terminology.match.setUpAffixes": "Set up prefixes and suffixes for this project",
    "terminology.match.addFormLabel": "Add form",
    "terminology.match.addFormPlaceholder": "Another spelling of this term…",

    // ── RenameSuggestionsDialog.tsx (bulk file/corpus rename suggestions) ───
    "terminology.renameSuggestions.title": "Review suggested names",
    "terminology.renameSuggestions.corpusChange": "Corpus: {current} → {suggested}",
    "terminology.renameSuggestions.applyButton": plural({
      one: "Apply {count} change",
      other: "Apply {count} changes",
    }),

    // ── GlossaryEditor.tsx inside the workspace shell — what is left of the
    // retired TerminologyPage.tsx's own chrome ──────────────────────────────
    "terminology.loadingLabel": "Loading terminology",
    "terminology.page.mergeDuplicatesButton": "Merge duplicates",
    // ── BibleEntityLinkSection.tsx (AQU-1693): the Bible person, place or
    // group a concept names, on the term detail page ────────────────────────
    "terminology.bibleLink.heading": "Bible person, place or group",
    "terminology.bibleLink.link": "Link to a Bible person, place or group",
    "terminology.bibleLink.linkedTo": "Linked to {name}",
    "terminology.bibleLink.change": "Change",
    "terminology.bibleLink.unlink": "Unlink",
    "terminology.bibleLink.book": "Book",
    "terminology.bibleLink.search": "Search names",
    "terminology.bibleLink.suggested": "Best matches",
    "terminology.bibleLink.empty": "No person, place or group in this book matches.",
    "terminology.bibleLink.loadFailed": "Bible data did not load. Try again when you are online.",
    "terminology.bibleLink.hint": "Voices and Who's Who use this entry's preferred rendering as the name.",
    // ── PronunciationSection.tsx / PronunciationPlayButton.tsx: how to say a
    // term, on the term detail page and in the editor's term popover ────────
    "terminology.pronunciation.heading": "Pronunciation",
    "terminology.pronunciation.hint": "Record or upload how this term is said, so anyone reading it aloud can hear it first.",
    "terminology.pronunciation.phoneticAria": "Phonetic spelling",
    "terminology.pronunciation.phoneticPlaceholder": "Phonetic spelling, for example eks-uh-JEE-sis",
    "terminology.pronunciation.play": "Play",
    "terminology.pronunciation.stop": "Stop",
    "terminology.pronunciation.playAria": "Play the pronunciation of {term}",
    "terminology.pronunciation.stopAria": "Stop the pronunciation of {term}",
    "terminology.pronunciation.playFailed": "The recording did not play. Try again.",
    "terminology.pronunciation.record": "Record",
    "terminology.pronunciation.recordAgain": "Record again",
    "terminology.pronunciation.stopRecording": "Stop and save",
    "terminology.pronunciation.upload": "Upload a file",
    "terminology.pronunciation.remove": "Remove recording",
    "terminology.pronunciation.saving": "Saving the recording",
    "terminology.pronunciation.tooLarge": "This recording is too large. Keep it under one minute, or 5 MB.",
    "terminology.pronunciation.notAudio": "This file is not audio. Choose a sound file.",
    "terminology.pronunciation.saveFailed": "The recording was not saved. Try again.",
    "terminology.pronunciation.micFailed": "The microphone did not start. Allow microphone access and try again.",
    // AQU-3025: InstructionsPane.tsx toasts.
    "terminology.livingMemory.instructions.answersSavedNoProvider": "Answers saved — no AI provider configured",
    "terminology.livingMemory.instructions.writeFailed": "Couldn't write the instructions",
    "terminology.livingMemory.instructions.projectNoEndpoint": "Add an endpoint under Project settings → AI → AI model (advanced), or switch back to the default Aquilla provider.",
    "terminology.livingMemory.instructions.projectNoKey": "Add the API key for your custom endpoint under Project settings → AI → AI model (advanced).",
    "terminology.livingMemory.instructions.personalNoEndpoint": "Your personal AI provider has no endpoint. Fix or clear it under Settings → Personal AI provider.",
    "terminology.livingMemory.instructions.personalNoKey": "Your personal AI provider needs an API key. Add or clear it under Settings → Personal AI provider.",
  },
  context: {
    _context: {
      description:
        "Termbase, glossary and translation memory — the translator's own reference " +
        "tooling, used continuously while translating rather than occasionally. Read in " +
        "the translator's language every working session. Never translate a user's own " +
        "source term, rendering, definition, note, or example sentence — those flow " +
        "through as {placeholder} values, verbatim, into the surrounding English " +
        "sentence, which IS translated.",
    },
    keys: {
      "terminology.termDetail.closeAria": {
        description: "Accessible name for the back/close button on the term detail header.",
      },
      "terminology.sharing.publishAria": {
        description: "Accessible name for the publish-to-org toggle switch.",
      },
      "terminology.editor.importAdded": {
        description:
          "Status line above the term list after a term-list file was imported: how many terms the import added. A full sentence; terminology.editor.importAlreadyListed may follow it after a space.",
        placeholders: { count: "Number of terms added; also selects the plural form." },
      },
      "terminology.editor.importAlreadyListed": {
        description:
          "Second sentence of the status line after a term-list import, shown after terminology.editor.importAdded only when some terms in the file were left out because the list already had them.",
        placeholders: { count: "Number of terms in the file the list already had; also selects the plural form." },
      },
      "terminology.editor.showArchived": {
        description:
          "Toggle button revealing archived (deprecated) glossary terms; {count} is the " +
          "archived-term count. English has no grammatical plural form here, but the " +
          "count still needs its own CLDR category per locale.",
        placeholders: { count: "The archived-term count." },
      },
      "terminology.row.notesAria": {
        description:
          "Accessible name for a glossary row's notes textarea; {term} is the concept's " +
          "own source headword (never translated).",
        placeholders: { term: "The concept's source headword, verbatim (not translated)." },
      },
      "terminology.row.renderingTextAria": {
        description:
          "Accessible name for a rendering's text input inside the expanded row; " +
          "{position} is its 1-based position among the concept's renderings.",
        placeholders: { position: "1-based position of this rendering in the list." },
      },
      "terminology.row.renderingStatusAria": {
        description:
          "Accessible name for a rendering's status <select>; {position} is its 1-based " +
          "position among the concept's renderings.",
        placeholders: { position: "1-based position of this rendering in the list." },
      },
      "terminology.row.removeRenderingAria": {
        description:
          "Accessible name for the button removing one rendering; {position} is its " +
          "1-based position among the concept's renderings.",
        placeholders: { position: "1-based position of this rendering in the list." },
      },
      "terminology.termDetail.addRenderingAria": {
        description:
          "Accessible name for the text input on the term detail page where a new rendering is typed.",
      },
      "terminology.termDetail.cycleStatusAria": {
        description:
          "Accessible name for the button on the term detail page that cycles one rendering's " +
          "status (required / allowed / forbidden); {rendering} is the rendering text and " +
          "{status} its current status word.",
        placeholders: {
          rendering: "The rendering's text as typed by the translator.",
          status: "The rendering's current status label (required, allowed, or forbidden).",
        },
      },
      "terminology.termDetail.removeRenderingAria": {
        description:
          "Accessible name for the button on the term detail page that removes one rendering; " +
          "{rendering} is the rendering text.",
        placeholders: { rendering: "The rendering's text as typed by the translator." },
      },
      "terminology.row.collapseRenderingsAria": {
        description: "Accessible name for the row expander toggle when it is open.",
      },
      "terminology.row.expandRenderingsAria": {
        description: "Accessible name for the row expander toggle when it is closed.",
      },
      "terminology.row.openDetailsAria": {
        description:
          "Accessible name for the button opening a concept's drill-down detail view; " +
          "{term} is the concept's own source headword (never translated).",
        placeholders: { term: "The concept's source headword, verbatim (not translated)." },
      },
      "terminology.row.acceptTermAria": {
        description: "Accessible name for the checkmark button accepting a draft (suggested) term.",
      },
      "terminology.row.dismissTermAria": {
        description: "Accessible name for the button dismissing (deleting) a draft term.",
      },
      "terminology.row.archiveTermAria": {
        description: "Accessible name for the button archiving (deprecating) an active term.",
      },
      "terminology.row.restoreTermAria": {
        description: "Accessible name for the button restoring an archived (deprecated) term.",
      },
      "terminology.livingMemory.noValidatedTranslationsAria": {
        description:
          "Accessible label on the Recent Examples empty-state region, read before its " +
          "title/description text.",
      },
      "terminology.livingMemory.referenceAria": {
        description:
          "Accessible label naming the cell reference on a validated-example card; " +
          "{reference} is the cell's own reference string (e.g. a verse/segment id).",
        placeholders: { reference: "The cell's reference label, verbatim (not translated)." },
      },
      "terminology.livingMemory.translationAria": {
        description: "Accessible label on the target-text line of a validated-example card.",
      },
      "terminology.livingMemory.validatedByAria": {
        description:
          "Accessible label listing the validators on a validated-example card; " +
          "{validators} is a comma-joined list of usernames (not translated).",
        placeholders: { validators: "Comma-joined validator usernames, verbatim." },
      },
      "terminology.livingMemory.loadingCountAria": {
        description: "Accessible label on the skeleton shown while the validated-cell count loads.",
      },
      "terminology.livingMemory.laneSwitchesEditor": {
        description:
          "Small note under the language-lane switcher in the Living Memory header: choosing a " +
          "language lane there also changes the lane the translation editor shows.",
      },
      "terminology.livingMemory.validatedCount": {
        description:
          "Header badge showing how many cells have reached the validation threshold; " +
          "{count} is that count, already locale-formatted.",
        placeholders: { count: "The validated-cell count, already locale-formatted." },
      },
      "terminology.livingMemory.goToTerminologyAria": {
        description: "Accessible name for the toolbar button linking to the Terminology page.",
      },
      "terminology.livingMemory.loadErrorPrefix": {
        description:
          "Prefix before the raw error message when Living Memory fails to load cells; " +
          "{message} is the underlying error's own text (not translated).",
        placeholders: { message: "The underlying fetch error's message, verbatim." },
      },
      "terminology.livingMemory.instructions.charCount": {
        description:
          "Counter under the project-instructions text box in Living Memory → " +
          "Instructions: how long the text is against its limit.",
        placeholders: {
          count: "Characters currently in the instructions, already locale-formatted.",
          max: "The maximum number of characters allowed, already locale-formatted.",
        },
      },
      "terminology.livingMemory.instructions.notWritten": {
        description:
          "Short status shown where the project instructions would be previewed " +
          "(the Living Memory index row, the Instructions row in Project settings → " +
          "AI) when the team has not written any instructions yet.",
        maxLength: 32,
      },
      "terminology.livingMemory.instructions.conflict": {
        description:
          "Notice above the Instructions buttons when a save was refused because the stored " +
          "instructions changed meanwhile (a teammate, or an answer added by Autopilot). The person's " +
          "unsaved text stays in the box until they choose 'Load latest' or 'Save mine anyway'.",
      },
      "terminology.livingMemory.instructions.loadLatest": {
        description:
          "Button in that notice: replace the unsaved text in the box with the instructions as now " +
          "stored (the unsaved text is dropped).",
        maxLength: 24,
      },
      "terminology.livingMemory.instructions.overwrite": {
        description:
          "Button in that notice: save the person's text anyway, replacing the newer stored " +
          "instructions (the other change is lost).",
        maxLength: 24,
      },
      "terminology.livingMemory.instructions.notSavedOnLeave": {
        description:
          "Warning toast after leaving the Instructions page: the last edit was not saved because " +
          "someone else changed the instructions first.",
      },
      "terminology.livingMemory.instructions.helpTitle": {
        description:
          "Title of the dialog opened by 'Help me write this' on the Instructions " +
          "pane: a short interview whose answers the AI turns into instructions.",
      },
      "terminology.livingMemory.instructions.helpFinish": {
        description:
          "Button on the last step of that interview: the AI summarizes the answers " +
          "and adds the summary to the project instructions text.",
        maxLength: 32,
      },
      "terminology.livingMemory.section.terminology.description": {
        description:
          "Living Memory index row for Terminology (opens the terminology page): what the termbase " +
          "is and how drafts use it — only the terms found in the line being translated are given.",
      },
      "terminology.livingMemory.section.checks.title": {
        description:
          "Name of the Living Memory section listing every check (project, organization, style and " +
          "built-in rules). Also its row in Project settings → AI.",
        maxLength: 24,
      },
      "terminology.livingMemory.section.checks.description": {
        description: "One sentence under that section's name: what a check is and that prompts mention it.",
      },
      "terminology.livingMemory.section.knowledge.title": {
        description:
          "Name of the Living Memory section holding the team's reference documents (style guides, " +
          "background). These are the team's sources of information, not the source text being translated.",
        maxLength: 24,
      },
      "terminology.livingMemory.section.knowledge.description": {
        description:
          "One sentence under that name. Must say truthfully that AI drafts use these documents only " +
          "when the project turns that on; the agent can always search them.",
      },
      "terminology.livingMemory.knowledge.useInDraftingLabel": {
        description:
          "Label of a switch above the project's reference documents. On: AI drafts are given matching " +
          "passages from them. Off by default.",
      },
      "terminology.livingMemory.knowledge.useInDraftingDescription": {
        description: "One sentence under that switch, saying what it does when on.",
      },
      "terminology.livingMemory.styleRules.loadError": {
        description:
          "Inline alert shown above the Style rules section when its library fetch " +
          "fails; {message} is the underlying error's own text (not translated).",
        placeholders: { message: "The underlying fetch error's message, verbatim." },
      },
      "terminology.livingMemory.styleRules.candidates.pendingCount": {
        description:
          "Badge beside the 'Proposed rules' heading counting the extracted style rules " +
          "still awaiting a human verdict; {count} is that count.",
        placeholders: { count: "Number of proposed style rules awaiting review." },
      },
      "terminology.livingMemory.styleRules.candidates.dismissRest": {
        description:
          "Button under the visible batch of proposed style rules that rejects every " +
          "proposal past that batch in one action; {count} is how many would go.",
        placeholders: { count: "Number of proposals past the visible batch." },
      },
      "terminology.livingMemory.styleRules.candidates.dismissedNotice": {
        description:
          "Line in the bar that replaces the dismissed proposals, reporting how many " +
          "were dismissed; {count} is that number. The bar carries the Undo button, " +
          "and the dismissal is only sent once the bar goes away.",
        placeholders: { count: "Number of proposals just dismissed." },
      },
      "terminology.livingMemory.styleRules.candidates.undoDismiss": {
        description:
          "Button in that bar which takes the dismissal back, returning those " +
          "proposals to the review queue. One or two words.",
      },
      "terminology.livingMemory.styleRules.candidates.citation": {
        description:
          "Small caption under a proposed rule naming the knowledge-base document the " +
          "rule was extracted from; {doc} is that document's own file name, verbatim.",
        placeholders: { doc: "The knowledge document's own name, verbatim (not translated)." },
      },
      "terminology.livingMemory.styleRules.applicability.removeAria": {
        description:
          "Accessible name for the trash button that deletes one applicability row " +
          "(one target a style rule is scoped to) in the 'Where this rule applies' dialog.",
      },
      "terminology.livingMemory.styleRules.extract.progress": {
        description:
          "Live progress line while extraction walks a knowledge document's sections; " +
          "{current} is the 1-based section being read and {total} the section count.",
        placeholders: {
          current: "1-based index of the section currently being read.",
          total: "Total number of sections in the chosen document.",
        },
      },
      "terminology.livingMemory.styleRules.extract.found": {
        description:
          "Running tally beside the extraction progress line: how many candidate rules " +
          "the pass has produced so far; {count} is that count.",
        placeholders: { count: "Number of candidate rules found so far." },
      },
      "terminology.livingMemory.styleRules.extract.saved": {
        description:
          "Completion summary after extraction finishes, stating how many rules were " +
          "added to the review queue; {count} is that count.",
        placeholders: { count: "Number of rules added as proposed." },
      },
      "terminology.livingMemory.styleRules.extract.failed": {
        description:
          "Inline alert in the extraction dialog when the run stops on an error; " +
          "{message} is the underlying error's own text (not translated).",
        placeholders: { message: "The underlying error's message, verbatim." },
      },
      "terminology.livingMemory.styleRules.refine.button": {
        description:
          "Button on an approved style rule's row that opens the dialog where AI reads " +
          "the project's segments and proposes finer targets for the rule. Sits beside " +
          "the 'Where it applies' button, so it must read as a distinct action.",
        maxLength: 16,
      },
      "terminology.livingMemory.styleRules.refine.progress": {
        description:
          "Live progress line while the refinement run reads segments; {current} is how " +
          "many segments have been judged and {total} how many the run will judge.",
        placeholders: {
          current: "Number of segments judged so far.",
          total: "Total number of segments this run inspects.",
        },
      },
      "terminology.livingMemory.styleRules.refine.matched": {
        description:
          "Running tally beside the refinement progress line: how many inspected " +
          "segments the rule was judged to govern; {count} is that count.",
        placeholders: { count: "Number of segments judged to match the rule so far." },
      },
      "terminology.livingMemory.styleRules.refine.truncated": {
        description:
          "Notice shown when the chosen scope holds more segments than one run may " +
          "inspect, so only the first {count} were read. Never silently sampled.",
        placeholders: { count: "Maximum number of segments one run inspects." },
      },
      "terminology.livingMemory.styleRules.refine.failed": {
        description:
          "Inline alert in the refinement dialog when the run stops on an error; " +
          "{message} is the underlying error's own text (not translated).",
        placeholders: { message: "The underlying error's message, verbatim." },
      },
      "terminology.livingMemory.styleRules.refine.coverage": {
        description:
          "Badge on one proposed target saying how many inspected segments it covers — " +
          "the evidence behind the proposal; {count} is that count.",
        placeholders: { count: "Number of inspected segments this proposed target covers." },
      },
      "terminology.livingMemory.styleRules.refine.confidence": {
        description:
          "Badge on one proposed target carrying how sure the AI was; {percent} is an " +
          "already-localized percentage such as '90%'.",
        placeholders: { percent: "Confidence as a formatted percentage, e.g. '90%'." },
      },
      "terminology.livingMemory.styleRules.refine.includeAria": {
        description:
          "Accessible name for the checkbox that keeps one proposed target in the set " +
          "about to be saved; {target} is the target's own address (a chapter label, " +
          "verse range or segment id), verbatim.",
        placeholders: { target: "The proposed target's own address, verbatim." },
      },
      "terminology.livingMemory.styleRules.refine.confirm": {
        description:
          "Primary button in the refinement dialog: saves the ticked proposals as " +
          "targets a person confirmed; {count} is how many are ticked.",
        placeholders: { count: "Number of proposed targets currently ticked." },
      },
      "terminology.livingMemory.genres.pickerAria": {
        description:
          "Accessible name for one document's genre dropdown in the Document genres " +
          "list; {file} is that document's own file name, verbatim.",
        placeholders: { file: "The document's own file name, verbatim (not translated)." },
      },
      "terminology.livingMemory.genres.resetAria": {
        description:
          "Accessible name for the button that removes a document's assigned genre so " +
          "it derives from its book code again; {file} is the document's own file name.",
        placeholders: { file: "The document's own file name, verbatim (not translated)." },
      },
      "terminology.livingMemory.genres.derived": {
        description:
          "Badge on a document whose genre was derived from its scripture book code " +
          "rather than assigned by a person. Sits next to the genre name.",
        maxLength: 20,
      },
      "terminology.livingMemory.genres.unclassified": {
        description:
          "Badge on a document with no genre at all — no assignment and no scripture " +
          "book code to derive one from. Sits where the genre name would be.",
        maxLength: 20,
      },
      "terminology.livingMemory.genres.suggestFailed": {
        description:
          "Inline alert under the Document genres heading when the classification run " +
          "fails; {message} is the underlying error's own text (not translated).",
        placeholders: { message: "The underlying error's message, verbatim." },
      },
      "terminology.common.occurrenceCount": {
        description:
          "Generic occurrence-count stat, rendered on the term detail header (cells " +
          "containing a concept's source term); {count} is that count. The candidate-term " +
          "row that was its other caller is gone, so it stays worded for reuse.",
        placeholders: { count: "The occurrence count." },
      },
      "terminology.termDetail.enforcedCount": {
        description:
          "Stat line on the term detail header: how many occurrences use an approved " +
          "rendering; {count} is that count.",
        placeholders: { count: "Number of occurrences using an approved rendering." },
      },
      "terminology.termDetail.infringedCount": {
        description:
          "Stat line on the term detail header: how many occurrences violate the " +
          "concept's approved/forbidden renderings; {count} is that count.",
        placeholders: { count: "Number of occurrences that violate the concept's renderings." },
      },
      "terminology.termDetail.atLeastCount": {
        description:
          "Stat line on the term detail header, shown in place of the exact occurrence " +
          "count when the server scan stopped before the end of the project; {count} is " +
          "the occurrences found so far, so the real total is that or more.",
        placeholders: { count: "Occurrences found before the scan stopped — a lower bound." },
      },
      "terminology.equivalents.noManagedRenderings": {
        description:
          "Empty-state line in the Managed panel; {term} is the concept's own source " +
          "headword, shown inside curly quotes (not translated).",
        placeholders: { term: "The concept's source headword, verbatim (not translated)." },
      },
      "terminology.equivalents.confidence": {
        description:
          "Confidence label beside a suggested translation; {confidence} is a " +
          "locale-formatted percentage showing how consistently the source term and " +
          "suggestion occur together across the project's translated examples.",
        placeholders: {
          confidence: "A locale-formatted percentage, such as 67%.",
        },
      },
      "terminology.lookup.applyAria": {
        description:
          "Accessible name for the Apply button on one rendering row in the lookup " +
          "popover; {rendering} is the user's own rendering text (not translated).",
        placeholders: { rendering: "The rendering's own text, verbatim (not translated)." },
      },
      "terminology.lookup.tooltipAria": {
        description:
          "Accessible label on the popover's root region; {term} is the source-side " +
          "token the user hovered or clicked (not translated).",
        placeholders: { term: "The looked-up source token, verbatim (not translated)." },
      },
      "terminology.violations.summary": {
        description:
          "Inline count next to the Violations card title; {total} is the total " +
          "infraction count (not itself the selector — {count} of concepts is), {count} " +
          "is how many distinct concepts have at least one violation.",
        placeholders: {
          total: "Total infraction count across every concept, already formatted.",
          count: "Number of distinct concepts with at least one violation (the plural selector).",
        },
      },
      "terminology.violations.inFile": {
        description:
          "Tooltip and screen-reader text on the file affordance of one infringing-cell " +
          "row in the Violations inbox, naming the file the cell lives in; {file} is the " +
          "user's own file name (not translated).",
        placeholders: { file: "The project file's own name, verbatim (not translated)." },
      },
      "terminology.violations.missingCount": {
        description:
          "Small chip on a concept's violation row: how many missing-approved-rendering " +
          "infractions it has; {count} is that count.",
        placeholders: { count: "Number of missing-approved-rendering infractions." },
      },
      "terminology.violations.forbiddenCount": {
        description:
          "Small chip on a concept's violation row: how many forbidden-rendering-present " +
          "infractions it has; {count} is that count.",
        placeholders: { count: "Number of forbidden-rendering-present infractions." },
      },
      "terminology.candidates.ngramLength": {
        description:
          "Word-count badge over a short span of text; {count} is that word count. " +
          "Rendered on a finished transcription take — the candidate-term row that was " +
          "its other caller is gone — so it stays worded without naming its container.",
        placeholders: { count: "Number of words the span holds." },
      },
      "terminology.sharing.unsubscribeAria": {
        description:
          "Accessible name for the trash button removing one termbase subscription; " +
          "{name} is that termbase's own project/display name (not translated).",
        placeholders: { name: "The subscribed termbase's own display name, verbatim." },
      },
      "terminology.compile.ruleName": {
        description:
          "Internal rule-engine display name compiled for an approved-rendering " +
          "requirement, surfaced verbatim wherever a generic TranslationRule's `name` " +
          "renders (e.g. the org Rules surface); {term} is the concept's own source " +
          "headword (not translated).",
        placeholders: { term: "The concept's source headword, verbatim (not translated)." },
      },
      "terminology.compile.ruleNameForbidden": {
        description:
          "Same as terminology.compile.ruleName, for the per-forbidden-rendering rule " +
          "variant; {term} is the concept's own source headword (not translated).",
        placeholders: { term: "The concept's source headword, verbatim (not translated)." },
      },
      "terminology.compile.approvedRequired": {
        description:
          "Rule description compiled for a concept's approved-rendering requirement, " +
          "surfaced in the violation/rules UI; {term} is the concept's source headword " +
          "and {renderings} is a comma-joined list of the user's own approved renderings " +
          "— neither is translated.",
        placeholders: {
          term: "The concept's source headword, verbatim (not translated).",
          renderings: "Comma-joined list of the user's own approved renderings, verbatim.",
        },
      },
      "terminology.compile.forbiddenRendering": {
        description:
          "Rule description compiled for one forbidden rendering, surfaced in the " +
          "violation/rules UI; {rendering} and {term} are the user's own text, not " +
          "translated.",
        placeholders: {
          rendering: "The forbidden rendering's own text, verbatim (not translated).",
          term: "The concept's source headword, verbatim (not translated).",
        },
      },
      "terminology.store.conceptNotFound": {
        description:
          "Thrown when mergeConcepts() is asked to merge a concept id that no longer " +
          "exists — an invariant guard, not an expected user-facing flow; {id} is the " +
          "missing concept's own id (not translated).",
        placeholders: { id: "The missing concept's own id, verbatim (not translated)." },
      },
      "terminology.addConcept.title": {
        description:
          "Title of the popover shown when the user selects source text and " +
          "chooses 'Add to terminology' — creates an entry from the selection.",
      },
      "terminology.addConcept.description": {
        description:
          "Body text under the 'Add to terminology' popover title, explaining that " +
          "confirming creates an entry the user can flesh out now or later on the " +
          "Terminology page.",
      },
      "terminology.addConcept.sourceTermPlaceholder": {
        description:
          "Placeholder text in the empty source-term input of the 'Add to terminology' " +
          "popover, before the user has typed or the selection has pre-filled it.",
      },
      "terminology.addConcept.sourceTermAriaLabel": {
        description:
          "Accessible name for the source-term input in the 'Add to terminology' popover. " +
          "The field also has a visible label (terminology.editor.sourceTermLabel), but " +
          "this aria-label is the value the input actually announces, so it must " +
          "independently read as a complete description of the field.",
      },
      "terminology.addConcept.createDraftAriaLabel": {
        description:
          "Accessible name for the primary submit button in the 'Add to terminology' " +
          "popover. Same act as terminology.editor.addTerm; kept as its own name " +
          "because this control sits in a popover, not the glossary page header.",
      },
      "terminology.addConcept.renderingAriaLabel": {
        description:
          "Accessible name for the optional rendering input in the 'Add to terminology' " +
          "popover. The field also has a visible label (terminology.editor.renderingLabel).",
      },
      "terminology.addConcept.savedToast": {
        description:
          "Success toast after a source-selection add saves. {term} is the source " +
          "headword the user just added, verbatim.",
        placeholders: { term: "The source headword just saved, verbatim (not translated)." },
      },
      "terminology.match.wildcardHint": {
        description:
          "Hint text under a term/form input explaining wildcard syntax: '*' matches " +
          "changing endings, e.g. 'grac*' for grace/graces/graced.",
      },
      "terminology.match.previewCount": {
        description:
          "Live match-preview stat while editing a concept's matching options, scoped " +
          "to the currently open file; {count} is the number of matching places found.",
        placeholders: { count: "The number of matches found in the current file." },
      },
      "terminology.match.formsLabel": {
        description:
          "Label above the list of discovered/added surface forms for a concept's " +
          "source term (e.g. alternate spellings the matcher hit).",
      },
      "terminology.match.formsEmpty": {
        description:
          "Empty state shown in place of the discovered-forms chip list when the " +
          "matcher has not found any occurrences yet.",
      },
      "terminology.match.moreForms": {
        description:
          "Button label that reveals the remaining discovered forms beyond the chip " +
          "list's initial display limit; {count} is how many more there are.",
        placeholders: { count: "The number of additional forms not yet shown." },
      },
      "terminology.match.excludeForm": {
        description:
          "Accessible name for a discovered-form chip's toggle button when the form " +
          "is currently included, offering to exclude it from matching. {form} is " +
          "the surface form itself, verbatim (not translated).",
        placeholders: { form: "The surface form, verbatim (not translated)." },
      },
      "terminology.match.includeForm": {
        description:
          "Accessible name for a discovered-form chip's toggle button when the form " +
          "is currently excluded, offering to include it back into matching. {form} " +
          "is the surface form itself, verbatim (not translated).",
        placeholders: { form: "The surface form, verbatim (not translated)." },
      },
      "terminology.match.optionsLabel": {
        description:
          "Section heading above the group of matching-option checkboxes (fold " +
          "marks, affixes, case sensitivity) for a concept's source term.",
      },
      "terminology.match.foldMarks": {
        description:
          "Checkbox label: when on, matching ignores combining marks such as vowel " +
          "points and accents on both the source term and the text being matched.",
      },
      "terminology.match.affixes": {
        description:
          "Checkbox label: when on, matching allows the project's configured " +
          "prefixes/suffixes to appear around the source term.",
      },
      "terminology.match.caseSensitive": {
        description:
          "Checkbox label: when on, matching requires the exact letter case of the " +
          "source term instead of matching case-insensitively.",
      },
      "terminology.match.setUpAffixes": {
        description:
          "Link/button shown instead of the affixes checkbox when the project has no " +
          "prefix/suffix inventory configured yet; opens the setup for it.",
      },
      "terminology.match.addFormLabel": {
        description:
          "Label for the control that lets a user manually add another spelling as " +
          "an alternate form of a concept's source term.",
      },
      "terminology.match.addFormPlaceholder": {
        description:
          "Placeholder text in the empty input for manually adding another spelling " +
          "of a concept's source term.",
      },
      "terminology.termDetail.goToCellAria": {
        description:
          "Accessible name for the jump-to-editor control on a term-detail occurrence. " +
          "{ref} is the cell's scripture/context reference (e.g. ROM 3:24).",
        placeholders: { ref: "The cell's reference label, verbatim (not translated)." },
      },
      "terminology.renameSuggestions.title": {
        description:
          "Dialog title for reviewing a batch of AI-suggested file renames (and, where " +
          "applicable, corpus reassignments) detected from file content.",
      },
      "terminology.renameSuggestions.corpusChange": {
        description:
          "Small caption under a rename suggestion, shown only when the suggestion also " +
          "moves the file to a different corpus grouping. 'Corpus' here is a file-" +
          "labeling/grouping term (a named collection of files), not a linguistics " +
          "corpus.",
        placeholders: {
          current: "The file's current corpus name, or an em dash placeholder if unset — not translated.",
          suggested: "The suggested new corpus name — not translated.",
        },
      },
      "terminology.renameSuggestions.applyButton": {
        description:
          "Primary button applying the checked rename suggestions; {count} is how many " +
          "are currently checked.",
        placeholders: { count: "Number of rename suggestions currently checked." },
      },
      "terminology.loadingLabel": {
        description:
          "Loading-panel label shown while the Terminology surface's initial data " +
          "is still loading. Rendered from the workspace shell's Suspense fallback " +
          "while the glossary loads — the standalone Terminology page that was the " +
          "other caller is gone — so it stays worded without naming its container.",
      },
      "terminology.page.mergeDuplicatesButton": {
        description:
          "Button opening the merge-duplicate-concepts dialog, shown only once the " +
          "project has 2+ concepts. This is the button's whole accessible name as " +
          "well as its visible text (AQU-2077): it carries no aria-label, so a " +
          "translation must stay speakable as a voice command.",
      },
      "terminology.bibleLink.heading": {
        description:
          "Heading of the term detail section that links a terminology entry to a " +
          "person, place or group in the Bible data (for example Jesus, Jerusalem, " +
          "the Pharisees).",
      },
      "terminology.bibleLink.link": {
        description:
          "Button on the term detail page that opens a list of Bible people, places " +
          "and groups to link this entry to.",
      },
      "terminology.bibleLink.linkedTo": {
        description: "States which Bible person, place or group this entry is linked to.",
        placeholders: { name: "The person's, place's or group's name, e.g. Jesus." },
      },
      "terminology.bibleLink.change": {
        description: "Button that reopens the list to link this entry to a different person, place or group.",
        maxLength: 20,
      },
      "terminology.bibleLink.unlink": {
        description: "Button that removes the link between this entry and the Bible person, place or group.",
        maxLength: 20,
      },
      "terminology.bibleLink.book": {
        description: "Accessible name of the drop-down that picks which Bible book's people, places and groups to list.",
      },
      "terminology.bibleLink.search": {
        description: "Placeholder and accessible name of the field that filters the list of names.",
      },
      "terminology.bibleLink.suggested": {
        description:
          "Small heading over the people, places or groups whose name matches this " +
          "entry's source term, listed first.",
      },
      "terminology.bibleLink.empty": {
        description: "Shown in place of the list when no person, place or group matches the filter.",
      },
      "terminology.bibleLink.loadFailed": {
        description: "Shown in place of the list when the Bible data could not be downloaded.",
      },
      "terminology.bibleLink.hint": {
        description:
          "Help text under the section heading. Voices and Who's Who are names of Bible " +
          "data features (who speaks in a verse; who a word refers to); translate them " +
          "the way the rest of the app does.",
      },
      "terminology.pronunciation.phoneticAria": {
        description:
          "Accessible name of the text box where someone types how a term is said, " +
          "spelled out by sound (not in the International Phonetic Alphabet).",
      },
      "terminology.pronunciation.playAria": {
        description:
          "Accessible name of the button that plays a recording of how a term is said.",
        placeholders: { term: "The term itself, in the project's source language." },
      },
      "terminology.pronunciation.stopAria": {
        description:
          "Accessible name of the button that stops a recording of how a term is said, " +
          "shown while it plays.",
        placeholders: { term: "The term itself, in the project's source language." },
      },
      "terminology.livingMemory.instructions.answersSavedNoProvider": {
        description: "Title of a warning toast: the person's answers are kept, but no AI can turn them into instructions.",
      },
      "terminology.livingMemory.instructions.writeFailed": {
        description: "Title of an error toast: the AI failed to turn the person's answers into instructions.",
      },
      "terminology.livingMemory.instructions.projectNoEndpoint": {
        description: "Text of a warning toast. An endpoint is the web address of an AI service. Use the same names as the settings screens.",
      },
      "terminology.livingMemory.instructions.projectNoKey": {
        description: "Text of a warning toast. Use the same names as the settings screens.",
      },
      "terminology.livingMemory.instructions.personalNoEndpoint": {
        description: "Text of a warning toast. An endpoint is the web address of an AI service. Use the same names as the settings screens.",
      },
      "terminology.livingMemory.instructions.personalNoKey": {
        description: "Text of a warning toast. Use the same names as the settings screens.",
      },
    },
  },
  surfaces: [],
})
