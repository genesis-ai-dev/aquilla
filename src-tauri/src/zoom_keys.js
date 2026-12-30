// Page half of the zoom shortcuts. zoom.rs wraps this function in a call and injects it
// before page scripts on every load; src/lib/offline/desktop-zoom-keys.test.ts runs it as is.
//
// `menuMissesItsKeys`: true where the View menu's accelerators don't fire while the page
// has focus (Windows), so the page has to act on = - 0 as well.
(menuMissesItsKeys) => {
  // Windows virtual-key codes of the menu's accelerators (WebView2 reports them as
  // keyCode), so page and menu agree on every keyboard layout.
  const MENU_KEYS = { 187: "in", 189: "out", 48: "reset" };

  window.addEventListener("keydown", (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    let step = null;
    if (event.key === "+" || event.code === "NumpadAdd") step = "in";
    else if (event.code === "NumpadSubtract") step = "out";
    else if (event.code === "Numpad0") step = "reset";
    else if (menuMissesItsKeys && event.ctrlKey && !event.metaKey && !event.shiftKey) {
      step = MENU_KEYS[event.keyCode] ?? null;
    }
    if (!step) return;
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (!invoke) return;
    event.preventDefault();
    invoke("zoom_step", { step }).catch(() => {});
  }, true);
}
