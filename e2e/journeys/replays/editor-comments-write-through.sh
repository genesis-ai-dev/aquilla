#!/usr/bin/env sh
# Replay of editor-comments-write-through.md. Creates its own project first.
. "$(dirname "$0")/_lib.sh"
NAME="Journey comments $(date +%H%M%S)"
FIXTURE="$(cd "$(dirname "$0")/../../fixtures" && pwd)/sample.md"
login alice || fail "login"
ab open "$BASE/orgs/$ORG/projects" >/dev/null && ab wait --load networkidle >/dev/null
ab find role button click --name "New project" >/dev/null || fail "New project button"
ab wait --text "Create new project" >/dev/null || fail "dialog"
ab find testid "project-source-scratch" click >/dev/null || fail "Start from scratch (AQU-2105 source step)"
ab find label "Project name" fill "$NAME" >/dev/null && ab find label "Source language" fill "en" >/dev/null && ab find label "Language lanes" fill "fr" >/dev/null || fail "fill create-project fields"
ab find role button click --name "Create project" >/dev/null || fail "Create project button"
ab wait --text "Open project" >/dev/null || fail "overview did not load"
ab find role button click --name "Open project" >/dev/null || fail "Open project button"
ab wait --load networkidle >/dev/null

# Import sample.md through Upload files -> Confirm import.
ab find role button click --name "Import" >/dev/null || fail "Import button"
ab wait --text "Upload files" >/dev/null || fail "import dialog"
ab find role button click --name "Upload files" >/dev/null || fail "Upload files card"
ab wait --text "Choose files" >/dev/null || fail "choose files panel"
ab upload "input[type=file]:not([webkitdirectory])" "$FIXTURE" >/dev/null || fail "select sample.md"
ab wait --text "Confirm import" >/dev/null || fail "import preview"
ab find role button click --name "Confirm import" >/dev/null || fail "Confirm import button"
ab wait "[data-cell-id]" >/dev/null || fail "editor did not show cells"

# Add comment lives in the popup behind row 1's `⋯`. The popup's buttons mount
# only while it is open; the `⋯` is always there, no hover needed. The popup is
# portalled out of the row, so Add comment is looked up page-wide.
# Right after an import the first row is drawn, then replaced within about
# 200 ms, and that closes a popup opened in between. Let the row settle first.
sleep 1
rowMenu='[data-cell-id] [data-slot="cell-action-rail-overflow"]'
ab click "$rowMenu" >/dev/null || fail "click row 1's More actions"
ab wait 'button[aria-label="Add comment"]' >/dev/null || fail "Add comment is not in row 1's More actions popup"
ab click 'button[aria-label="Add comment"]' >/dev/null || fail "click Add comment"
# The drawer's placeholder ("Leave a comment…") is not rendered text, so
# `wait --text` never sees it. Wait for the drawer container instead.
ab wait "[data-testid='comments-drawer']" >/dev/null || fail "comments panel did not open"

COMMENT="e2e-agent-comment-$(date +%H%M%S)"
boxRef=$(ab snapshot -i -c -s "[data-testid='comments-drawer']" | grep -o 'textbox "New thread" \[ref=e[0-9]*' | grep -o 'e[0-9]*$' | head -1)
[ -n "$boxRef" ] || fail "new-thread textbox not found in drawer"
ab fill "@$boxRef" "$COMMENT" >/dev/null || fail "type comment"
postRef=$(ab snapshot -i -c -s "[data-testid='comments-drawer']" | grep -o 'button "Post" \[ref=e[0-9]*' | grep -o 'e[0-9]*$' | head -1)
[ -n "$postRef" ] || fail "Post button not found"
ab click "@$postRef" >/dev/null || fail "click Post"
ab wait --text "$COMMENT" >/dev/null || fail "comment text never appeared"

# The posted comment body is plain text, not an interactive element, so it
# never shows in an `-i` snapshot (count()'s basis) even though it is on the
# page. Read the drawer's rendered text directly instead.
drawerText=$(ab get text "[data-testid='comments-drawer']")
case "$drawerText" in
  *"$COMMENT"*) ;;
  *) fail "comment text not in drawer" ;;
esac
[ "$(count "1 open comment" "[data-cell-id]:first-of-type")" -ge 1 ] || fail "row's open-comment badge did not update"
# The sidebar count follows the comment by about half a second.
ab wait --fn "[...document.querySelectorAll('aside button')].some(b => /^Comments\\s*1\$/.test(b.textContent.trim()))" >/dev/null 2>&1
[ "$(count "Comments 1" "aside")" -ge 1 ] || fail "sidebar Comments count did not update"
pass "comment '$COMMENT' write-through: drawer, row badge, and sidebar count all updated"
