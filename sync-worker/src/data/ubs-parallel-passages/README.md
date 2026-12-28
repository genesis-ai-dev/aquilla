# UBS Parallel Passage Database

UBS Parallel Passage Database, © 2023 United Bible Societies.
Licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); full text in `LICENSE.md`.

- Source: https://github.com/ubsicap/ubs-open-license/tree/main/parallel%20passages (commit fd7bcf88b20a1522d3916f437f012c561466fe7b)
- `passages.json` is `ParallelPassages.xml` with its format changed from XML to JSON by
  `sync-worker/scripts/build-parallel-data.mjs`. The content is unmodified: every passage and
  verse, in order, with its word marks. Each verse is `[reference, language, marks]`.

This folder keeps its own licence, separate from the rest of the repository. Do not edit
`passages.json` or merge other data into it: a changed version has to be shared under CC BY-SA too.
References use the original-language (Hebrew and Greek) verse numbering. They are converted to a
project's numbering when looked up (`src/lib/parallels/versification.ts`), never in the file.
