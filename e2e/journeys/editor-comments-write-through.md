# Post a comment on a cell and see it write through

Smoke twin: `e2e/specs/editor/comments.smoke.spec.ts`

## Preconditions

- Logged in as `alice`.
- A fresh project (create one first; see `projects-create.md`).
- The fixture `e2e/fixtures/sample.md` is on disk.

## Steps

1. From the project overview click **Open project**, then import `sample.md` (see `editor-import-and-edit.md` steps 2-3). The editor shows seven cells.
2. Click the first row's `⋯` button, on the target side (its name starts **More actions · Translation for**), then click **Add comment** in the popup.
3. A comments panel opens on the right with the heading **Comments** and a textbox named **New thread**.
4. Type a unique sentence into that box. The **Post** button goes from disabled to enabled once there is text.
5. Click **Post**.

## Expected end state

- The comment text appears in the comments panel, attributed to `alice`.
- The first row now carries an open-comment badge (button named **1 open comment — view comments**), visible without hovering.
- The sidebar's **Comments** nav button now reads **Comments 1**.

## Counts as a failure

- **Add comment** is not in the row's `⋯` popup.
- The comments panel does not open, or **Post** stays disabled after typing.
- The typed comment is not in the panel after posting.
- The row's open-comment badge or the sidebar's comment count does not update.

## Notes for the agent

**Add comment** lives in the popup behind the row's `⋯` (`[data-slot="cell-action-rail-overflow"]`), and the popup's buttons are not in the page until it is open. The `⋯` itself is always there, so no hover is needed. The popup is drawn outside the row, so look for **Add comment** in the whole page, not inside the row. Right after an import, wait a second before opening the `⋯`: the first row is drawn and then replaced within about 200 ms, which closes a popup opened in between.

Once posted, do not re-check the panel by re-hovering the row: the open-comment badge and the sidebar's "Comments N" count are both always-visible, so they are the steadier things to assert against.

The textbox's placeholder, **Leave a comment…**, is not rendered text, so `wait --text` never matches it even though the drawer is open. Wait for the drawer container itself instead, then find the textbox by its name, **New thread**. The same gap applies to reading the posted comment back: it is plain text, not an interactive element, so an `-i` (interactive-only) snapshot never shows it even though it is on the page. Use `get text` on the drawer to read it.
