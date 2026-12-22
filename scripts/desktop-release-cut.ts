// Decides whether the desktop shell needs a release, and writes the version
// bump when it does. .github/workflows/desktop-release-cut.yml acts on the
// plan; the rules are in scripts/lib/desktop-release.ts::planCut and
// docs/DESKTOP-RELEASES.md.
//
//   tsx scripts/desktop-release-cut.ts plan          → the plan, as JSON
//   tsx scripts/desktop-release-cut.ts bump 0.2.4 0.2.5
//   tsx scripts/desktop-release-cut.ts tag-guard 0.2.6   → exit 1 if tagging it is unsafe
//
// `plan` reads BUMP_PR_OPEN=true|false from the environment (the workflow looks
// for a bump branch in this repository; a local run defaults to false).
//
// `plan` and `tag-guard` also read RESERVED_VERSIONS: versions spoken for
// without a tag (draft releases, in-flight bump branches), space- or
// comma-separated, with or without the `v`. `tag-guard` runs immediately
// before the tag is pushed, on freshly fetched tags, because the version the
// plan chose can be taken in the minutes a bump's checks take (AQU-2975).

import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { readMinShellVersion } from "./lib/desktop-bundle"
import { bumpVersionFile, planCut, readVersionFile, tagProblems, VERSION_FILES } from "./lib/desktop-release"

const root = path.resolve(import.meta.dirname, "..")
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim()
const lines = (text: string) => text.split("\n").filter((l) => l.length > 0)

const [command, ...args] = process.argv.slice(2)

const reservedVersions = (process.env.RESERVED_VERSIONS ?? "")
  .split(/[\s,]+/)
  .filter((v) => v.length > 0)
  .map((v) => v.replace(/^v/, ""))

const taggedVersions = () => lines(git("tag", "-l", "v*")).map((t) => t.slice(1))

if (command === "plan") {
  const headVersion = readMinShellVersion(readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8"))
  const tagged = taggedVersions()
  const changedSinceTag = tagged.includes(headVersion) ? lines(git("diff", "--name-only", `v${headVersion}`, "HEAD")) : []
  const plan = planCut({
    headVersion,
    taggedVersions: tagged,
    changedSinceTag,
    bumpPrOpen: process.env.BUMP_PR_OPEN === "true",
    reservedVersions,
  })
  process.stdout.write(`${JSON.stringify(plan)}\n`)
} else if (command === "tag-guard" && args.length === 1) {
  const version = args[0].replace(/^v/, "")
  const versionCopies = Object.fromEntries(
    VERSION_FILES.map((file) => [file, readVersionFile(file, readFileSync(path.join(root, file), "utf8"))]),
  )
  const problems = tagProblems({ version, taggedVersions: taggedVersions(), reservedVersions, versionCopies })
  if (problems.length > 0) {
    process.stderr.write(`refusing to tag v${version}:\n${problems.map((p) => `  - ${p}`).join("\n")}\n`)
    process.exit(1)
  }
  process.stdout.write(`v${version} is free and every version copy says ${version}\n`)
} else if (command === "bump" && args.length === 2) {
  const [from, to] = args
  for (const file of VERSION_FILES) {
    const full = path.join(root, file)
    writeFileSync(full, bumpVersionFile(file, readFileSync(full, "utf8"), from, to))
  }
  process.stdout.write(`bumped ${VERSION_FILES.join(", ")} from ${from} to ${to}\n`)
} else {
  process.stderr.write("usage: desktop-release-cut.ts plan | bump <from> <to> | tag-guard <version>\n")
  process.exit(2)
}
