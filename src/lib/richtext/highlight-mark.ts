// A highlight on words (`<mark>`), kept through editing so a Word line's
// highlighting reaches the export. Editors flag words this way for a later
// pass; it is carried like bold, with no colour of its own in the line (the
// export writes the source paragraph's colour).
import { Mark } from "@tiptap/core"

export const HighlightMark = Mark.create({
  name: "highlight",
  parseHTML() {
    return [{ tag: "mark" }]
  },
  renderHTML() {
    return ["mark", 0]
  },
})
