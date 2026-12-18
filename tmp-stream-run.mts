// Scratch runner (deleted before finishing).
import fs from "node:fs";
import JSZip from "jszip";
import {
    applyBibleSwapWithShared,
    applyLanguagePlanRefinements,
    applyStreamSwap,
    buildVersificationPlan,
    buildBibleSwapSharedResources,
    normalizeBibleStoryXmlGlyphs,
} from "./src/partner-integrations/biblica/bible-swap/index";
import {
    parseValidatorStory,
    runValidatorAnalysis,
    VALIDATOR_STATUS_LABELS,
} from "./src/partner-integrations/biblica/bible-swap/scripts/validatorHarness";

async function story(p: string): Promise<string> {
    const zip = await JSZip.loadAsync(fs.readFileSync(p));
    let big = "";
    for (const [k, e] of Object.entries(zip.files)) {
        if (!k.startsWith("Stories/") || e.dir) continue;
        const x = await e.async("string");
        if (x.length > big.length) big = x;
    }
    return big;
}

const [studyPath, biblePath, language, volume, outPath] = process.argv.slice(2);
const studyXml = await story(studyPath);
const bibleXml = normalizeBibleStoryXmlGlyphs(await story(biblePath));
let t = Date.now();
const shared = buildBibleSwapSharedResources(bibleXml, "structure", language);
console.log(`shared ${Date.now() - t} ms`);
t = Date.now();
const engine = process.env.STREAM_ENGINE ?? "";
try {
    const { xml, stats } =
        engine === "stream"
            ? applyStreamSwap(studyXml, bibleXml)
            : applyBibleSwapWithShared(studyXml, bibleXml, "structure", shared, {
                  versificationPlan:
                      language === "russian"
                          ? undefined
                          : applyLanguagePlanRefinements(
                                language,
                                volume,
                                buildVersificationPlan(studyXml, bibleXml)
                            ),
                  language,
                  studyVolume: volume,
              });
    console.log(`swap ${Date.now() - t} ms; verses ${stats.replacedCount}; chapters ${stats.chaptersReplaced}`);
    if (outPath) fs.writeFileSync(outPath, xml);
    const analysis = runValidatorAnalysis(
        parseValidatorStory(studyXml),
        parseValidatorStory(bibleXml),
        parseValidatorStory(xml)
    );
    console.log(JSON.stringify(analysis.verseCounts), `issues ${analysis.issues.length}`);
    const by = new Map<string, string[]>();
    for (const r of analysis.issues) {
        const label = VALIDATOR_STATUS_LABELS[r.status];
        by.set(label, [...(by.get(label) ?? []), `${r.book} ${r.chapter}:${r.verse}`]);
    }
    for (const [label, keys] of by) console.log(`  ${label} (${keys.length}): ${keys.slice(0, 40).join(", ")}`);
    if (process.env.STREAM_DETAIL) {
        for (const r of analysis.issues.slice(0, 6)) {
            console.log(`--- ${r.book} ${r.chapter}:${r.verse} ${r.status} ${r.detail}`);
            console.log(`  bible : ${r.bibleText}`);
            console.log(`  export: ${r.exportText}`);
        }
    }
} catch (error) {
    console.log(`swap FAILED after ${Date.now() - t} ms: ${(error as Error).message}`);
}
