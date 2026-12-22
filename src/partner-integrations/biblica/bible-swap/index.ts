/**
 * Bible Swap — public API
 *
 * Two replacement modes:
 *  - **surgical**: replace only prose `<Content>` inside Study CSRs (default)
 *  - **structure**: replace whole chapter text blocks with Bible paragraph XML
 */

export type {
    BibleSwapMode,
    BibleVerseIndex,
    ChapterBlockIndex,
    ChapterTextBlock,
    SwapStats,
    VerseEntry,
    VerseKey,
} from "./types";

export { verseKey, chapterBlockKey } from "./types";
export { PSA_BOOK_CODE } from "./psalmVersification";

export {
    buildBibleVerseIndex,
    applySurgicalSwapToStudyXml,
    scanStudyStoryForSwap,
    findStudyBookRegions,
    mergeStudyStoryScans,
    listVerseKeys,
    SKIPPED_BOOK_CODES,
} from "./surgicalSwap";
export type { StudyStoryScan, StudyBookRegion } from "./surgicalSwap";

export {
    buildBibleChapterBlockIndex,
    applyStructureSwapToStudyXml,
} from "./structureSwap";

export {
    applyStreamSwap,
    applyStreamSwapToStudyXml,
    buildBibleStream,
    StreamSwapError,
} from "./streamSwap";
export type { BibleStream } from "./streamSwap";

export { buildChapterBlockIndex } from "./chapterBlocks";
export { keepStudyBoxesTogether } from "./studyBoxKeeps";

export { normalizeBibleStoryXmlGlyphs } from "./bibleTextNormalization";
export {
    mergeBibleHeadingStylesIntoStudyStylesXml,
    mergeBibleSmallCapsCharacterStylesIntoStudyStylesXml,
    stampPortugueseHyphenationLanguage,
    applyTranslatedBibleTypography,
    applyTranslatedBiblePreferences,
    retargetFootnoteCharacterFonts,
} from "./headingStyleMerge";
export {
    characterStyleBlockIsSmallCaps,
    isDivineNameCharacterStyle,
    rewriteAllCapsSenhor,
} from "./divineNameStyles";
export { canonicalizeParagraphStyle, isHeadingRoleTitleStyle } from "./paragraphStyleRoles";

export {
    buildCompatVerseIndex,
    serializeCompatVerseIndex,
    deserializeCompatVerseIndex,
} from "./compatVerseIndex";
export type { CompatVerseIndex, CompatVerseIndexSerialized } from "./compatVerseIndex";

export {
    buildVersificationPlan,
    buildVersificationPlanFromIndices,
    summarizeVersificationPlan,
    resolveVersePlan,
    bibleSlicesForStudyRange,
    extractBibleXmlForSlices,
    findStudyChapterInsertPosition,
    listPsalmChapterNumbersFromStory,
    sortedPsalmChapterNumbers,
    collectVersificationChanges,
    mergeVersificationChanges,
} from "./versificationPlan";
export type {
    VersificationPlan,
    VersificationPlanSummary,
    VersificationPlanStats,
    StructureChapterPlan,
    BibleVerseRef,
    BibleVerseSlice,
    VersePlanAction,
    BibleSwapVerseChange,
    BibleSwapVerseRedirect,
    BibleSwapStructureInsert,
    BibleSwapVersificationChanges,
} from "./versificationPlan";

export {
    ANY_BIBLE_SWAP_LANGUAGE,
    BIBLE_SWAP_LANGUAGES,
    isMappedBibleSwapLanguage,
    studyVolumeFromFileName,
    deserializeVersificationPlan,
    getBibleSwapLanguageStrategy,
    resolveSwapModeForLanguage,
    applyLanguagePlanRefinements,
} from "./language-mappings";
export type {
    BibleSwapLanguageOption,
    BibleSwapMappingDocument,
    SerializedVersificationPlan,
    BibleSwapLanguageStrategy,
} from "./language-mappings";

import type { BibleSwapMode, ChapterBlockIndex, SwapStats } from "./types";
import type { BibleVerseIndex } from "./types";
import { applySurgicalSwapToStudyXml, buildBibleVerseIndex, scanStudyStoryForSwap } from "./surgicalSwap";
import type { StudyStoryScan } from "./surgicalSwap";
import {
    applyStructureSwapToStudyXml,
    buildBibleChapterBlockIndex,
} from "./structureSwap";
import { keepStudyBoxesTogether } from "./studyBoxKeeps";
import { applyStreamSwapToStudyXml, buildBibleStream, type BibleStream } from "./streamSwap";
import type { VersificationPlan } from "./versificationPlan";
import { buildVersificationPlanFromIndices } from "./versificationPlan";
import {
    applyLanguagePlanRefinements,
    getBibleSwapLanguageStrategy,
    resolveSwapModeForLanguage,
} from "./language-mappings";

/** Bible-side indexes built once and reused across many study Story XML files. */
export interface BibleSwapSharedResources {
    bibleVerseIndex: BibleVerseIndex;
    bibleChapterIndex?: ChapterBlockIndex;
    /** Built on first use by a strategy whose Structure engine is `"stream"`. */
    bibleStream?: BibleStream;
}

export function buildBibleSwapSharedResources(
    bibleStoryXml: string,
    mode: BibleSwapMode = "surgical",
    language?: string
): BibleSwapSharedResources {
    const strategy = getBibleSwapLanguageStrategy(language);
    const bibleVerseIndex = buildBibleVerseIndex(bibleStoryXml);
    const bibleChapterIndex =
        mode === "structure"
            ? buildBibleChapterBlockIndex(bibleStoryXml, strategy.chapterBlockOptions)
            : undefined;
    return { bibleVerseIndex, bibleChapterIndex };
}

/**
 * Apply swap using pre-built Bible indexes (avoids re-parsing the Bible for each study story).
 * Without a caller-supplied plan, the versification plan (replace, remove, insert)
 * is built from this story and the selected Bible. Keys that this story does not
 * contain are ignored. A language strategy may force Structure for a volume and
 * patch the plan after it is built.
 */
export function applyBibleSwapWithShared(
    studyStoryXml: string,
    bibleStoryXml: string,
    mode: BibleSwapMode,
    shared: BibleSwapSharedResources,
    options?: {
        studyScan?: StudyStoryScan;
        versificationPlan?: VersificationPlan;
        language?: string;
        studyVolume?: string;
    }
): { xml: string; stats: SwapStats } {
    const strategy = getBibleSwapLanguageStrategy(options?.language);
    const volume = options?.studyVolume ?? "";
    const effectiveMode = volume
        ? resolveSwapModeForLanguage(strategy, volume, mode)
        : mode;

    if (effectiveMode === "structure" && strategy.structureEngine === "stream") {
        // The Bible's own order decides the scripture, so no plan is built.
        // A swap that fails its own check throws; the export then falls back
        // to notes-only with the reason.
        shared.bibleStream ??= buildBibleStream(bibleStoryXml);
        const swapped = applyStreamSwapToStudyXml(studyStoryXml, shared.bibleStream);
        return { xml: keepStudyBoxesTogether(swapped.xml), stats: swapped.stats };
    }

    const studyScan = options?.studyScan ?? scanStudyStoryForSwap(studyStoryXml);

    let versificationPlan =
        options?.versificationPlan ??
        buildVersificationPlanFromIndices(
            studyStoryXml,
            studyScan.studyIndex,
            shared.bibleVerseIndex
        );
    if (options?.language && volume) {
        versificationPlan = applyLanguagePlanRefinements(
            options.language,
            volume,
            versificationPlan
        );
    }

    const swapped =
        effectiveMode === "structure"
            ? applyStructureSwapToStudyXml(
                  studyStoryXml,
                  shared.bibleChapterIndex ??
                      buildBibleChapterBlockIndex(bibleStoryXml, strategy.chapterBlockOptions),
                  {
                      bibleStoryXml,
                      versificationPlan,
                      bibleVerseIndex: shared.bibleVerseIndex,
                  }
              )
            : applySurgicalSwapToStudyXml(studyStoryXml, shared.bibleVerseIndex, {
                  versificationPlan,
                  studyScan,
              });
    return { xml: keepStudyBoxesTogether(swapped.xml), stats: swapped.stats };
}

/** @deprecated Use applySurgicalSwapToStudyXml or applyBibleSwap with mode. */
export function applyBibleSwapToStudyXml(
    studyStoryXml: string,
    index: BibleVerseIndex
): { xml: string; stats: SwapStats } {
    return applySurgicalSwapToStudyXml(studyStoryXml, index);
}

/**
 * Apply Bible swap using the selected mode.
 */
export function applyBibleSwap(
    studyStoryXml: string,
    bibleStoryXml: string,
    mode: BibleSwapMode = "surgical"
): { xml: string; stats: SwapStats } {
    const shared = buildBibleSwapSharedResources(bibleStoryXml, mode);
    return applyBibleSwapWithShared(studyStoryXml, bibleStoryXml, mode, shared);
}
