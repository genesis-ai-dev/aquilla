// The words of `text` that `against` does not have, marked. Shared by the
// Parallels panel (two sources) and the check view (two translations).

import { diffSourceTokens } from "@/lib/search/fuzzy-match"

export function ParallelDiff({ text, against }: { text: string; against: string }) {
  if (!against.trim()) return <>{text}</>
  return (
    <>
      {diffSourceTokens(against, text).map((segment, index) =>
        segment.kind === "removed" ? null : segment.kind === "added" ? (
          <mark
            key={index}
            className="rounded-sm bg-amber-300/50 px-0.5 text-inherit dark:bg-amber-400/30"
          >
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  )
}
