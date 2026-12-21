import type { BibleSwapLanguageStrategy } from "./types";
import { ALL_STUDY_VOLUMES } from "./types";

/**
 * Russian numbers the Psalms the Synodal way: English Psalms 9 and 10 are
 * Russian Psalm 9, English 116 is Russian 114 and 115, and most psalm titles
 * are numbered verses. Looking chapters up by number therefore pairs the
 * wrong psalms. A Structure swap runs the stream engine, which writes the
 * Russian Bible's scripture in its own order and only places the study's
 * notes. JOB-SNG always uses Structure.
 *
 * `chapterBlockOptions` still applies to the shared Bible index the export
 * builds for every language.
 */
export const russianStrategy: BibleSwapLanguageStrategy = {
    id: "russian",
    label: "Russian",
    hasMappings: false,
    availableVolumes: ALL_STUDY_VOLUMES,
    preferredMode: "structure",
    forceStructureVolumes: ["JOB-SNG"],
    structureEngine: "stream",
    minUsableProjectedMatchPercent: 80,
    chapterBlockOptions: {
        retainSectionHeadings: true,
        retainSpeakerLabels: true,
        retainAcrosticHeadings: true,
    },
    description:
        "Russian Bible. Structure recommended; JOB-SNG always uses Structure. The scripture follows the selected Bible file's own chapters and verses, and the study notes keep their place.",
};
