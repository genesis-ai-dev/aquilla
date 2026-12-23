"""Allow Jev to submit a focused single-line input with the Enter key.

Inline-rename inputs (for example the sidebar file row in FileRow.tsx) have no
Save button and commit on Enter or blur. Upstream jev-ultrafast exposes click,
fill, select, scroll, and wait, and turns any other observed action kind into a
top-level control choice automatically (jev_ultrafast/model.py:action_space).

Exposing `press_enter` only while a visible, editable single-line <input> has
focus lets Jev submit inline inputs without offering Enter on multiline
editors (textarea or contenteditable) where Enter inserts a newline.

No Jev import here, so this file is testable without the pinned environment.
"""

PRESS_ENTER_KIND = "press_enter"
PRESS_ENTER_ACTION = {
    "id": "press_enter",
    "kind": PRESS_ENTER_KIND,
    "label": "Press Enter to submit the focused input",
}

FOCUSED_SINGLE_LINE_INPUT_JS = """(() => {
  const e = document.activeElement;
  if (!e || e.tagName !== "INPUT" || !e.isConnected) return false;
  const type = (e.getAttribute("type") || "text").toLowerCase();
  if (!["text", "search", "email", "url", "tel", "number"].includes(type)) return false;
  if (e.disabled || e.readOnly || e.getAttribute("aria-disabled") === "true"
      || e.getAttribute("aria-readonly") === "true") return false;
  if (e.closest('[aria-hidden="true"],[aria-disabled="true"],[inert]')) return false;
  const r = e.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight
    && r.right > 0 && r.left < innerWidth
    && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
})()"""


def with_enter_action(page, focused, fingerprint_fn):
    """Attach the press_enter control action when a single-line input is focused.

    Leaves `page["marker"]` untouched so upstream's DOM freshness check
    continues to match READ_STATE verbatim, and recomputes `fingerprint` so
    `page_changed` detection accounts for the updated action list.
    """
    if not focused:
        return page
    actions = page.get("actions", [])
    if any(action.get("kind") == PRESS_ENTER_KIND for action in actions):
        return page
    updated = {**page, "actions": [*actions, dict(PRESS_ENTER_ACTION)]}
    updated["fingerprint"] = fingerprint_fn(updated)
    return updated


def dispatch_enter(call):
    """Send a real Enter keypress sequence through CDP."""
    key_params = {
        "key": "Enter",
        "code": "Enter",
        "windowsVirtualKeyCode": 13,
        "nativeVirtualKeyCode": 13,
    }
    call("Input.dispatchKeyEvent", type="rawKeyDown", **key_params)
    call("Input.dispatchKeyEvent", type="char", text="\r", unmodifiedText="\r", **key_params)
    call("Input.dispatchKeyEvent", type="keyUp", **key_params)
