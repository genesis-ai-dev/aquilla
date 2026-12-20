// Emulated desktop shell: makes a web build of Aquilla believe it runs inside
// the desktop app, so a browser walk can reach the screens that exist only
// there ("This computer", the Paratext bridge, desktop-only controls).
//
// The QA walker loads this file as a page init script, before any app code:
//
//   await context.addInitScript({ path: "desktop-shell.js" })
//
// What it is, and is not:
//   - It answers the shell's READ commands with "nothing there" (no update, no
//     linked folders, online). Three reads can be staged; see `seed` below.
//   - It refuses every command with an effect outside the page (files, the
//     keychain, the system browser, updates, restart). A refused call rejects
//     with a "desktop-shell:" message and is listed in `refused()`. A claim
//     that depends on a refused command needs the real desktop build.
//   - It keeps nothing across a reload. Anything the real shell remembers
//     between launches cannot be shown with it.
//   - It proves what the web code draws when it is on desktop. It proves
//     nothing about the Rust side; `e2e/tauri/` does that on a real build.
//
// `src/lib/offline/desktop-shell.test.ts` fails when the real shell gains or loses a
// command and this file has not said how to treat it.
//
// Plain script on purpose: no imports, no build step, safe to fetch and inject
// as is. Rules for walking with it: e2e/journeys/PR-BOT.md, "A desktop-only
// claim is walked under the emulated desktop shell".
(() => {
  "use strict"
  if (window.__AQUILLA_DESKTOP_SHELL__) return

  const VERSION = "0.0.0-emulated"
  const MAX_CALLS = 1000

  // Staged before load:  window.__AQUILLA_DESKTOP_SHELL_SEED__ = { online: false }
  // or while running:    window.__AQUILLA_DESKTOP_SHELL__.seed({ online: false })
  //   online      what get_connectivity answers (default true)
  //   paratext    fields of the discovery answer: roots, projects, registeredUser, paratextRunning
  //   dialogOpen  what the native "choose a folder/file" dialog returns (default null = cancelled)
  const state = { online: true, paratext: {}, dialogOpen: null }
  const seed = (next) => {
    if (!next || typeof next !== "object") return
    if ("online" in next) state.online = next.online
    if ("dialogOpen" in next) state.dialogOpen = next.dialogOpen
    if (next.paratext && typeof next.paratext === "object") state.paratext = { ...state.paratext, ...next.paratext }
  }
  seed(window.__AQUILLA_DESKTOP_SHELL_SEED__)

  const discovery = () => ({
    roots: [],
    projects: [],
    registeredUser: null,
    paratextRunning: false,
    ...state.paratext,
  })

  // Commands of src-tauri/src/lib.rs the shell answers. Reads, and calls whose
  // only effect is inside the shell process (a probe URL, a watch that never fires).
  const ANSWERED = {
    get_connectivity: () => state.online,
    set_connectivity_probe_url: () => null,
    connectivity_hint: () => null,
    set_llm_config: () => null,
    google_login_supported: () => false,
    google_private_session_supported: () => false,
    take_google_callback: () => null,
    check_bundle_update: () => null,
    bundle_booted: () => null,
    get_bundle_status: () => ({ version: VERSION, sha: "", source: "embedded", staged: null, lastRollback: null }),
    download_app_update: () => null,
    desktop_transition: () => null,
    update_space_report: () => [],
    can_refresh_bundle: () => false,
    set_update_limit: () => null,
    paratext_discover: discovery,
    paratext_user_roots: () => discovery().roots.filter((root) => root.source === "user").map((root) => root.path),
    paratext_is_running: () => discovery().paratextRunning,
    paratext_watch: () => null,
    paratext_unwatch: () => null,
    local_folder_watch: () => null,
    local_folder_unwatch: () => null,
    titlebar_double_click: () => null,
  }

  // Commands of src-tauri/src/lib.rs the shell refuses: each one reads or changes
  // something outside the page that an emulation would have to invent.
  const NATIVE = [
    "metered_bundle",
    "fs_read_file", "fs_write_file", "fs_unlink", "fs_mkdir", "fs_rmdir", "fs_readdir", "fs_stat", "fs_reset_repo",
    "get_token", "set_token", "clear_token", "get_refresh_token",
    "open_auth_browser", "cancel_auth_browser", "simulate_deep_link_callback",
    "get_llm_config", "zoom_step",
    "bundle_storage_wait",
    "check_installer_space",
    "refresh_bundle",
    "confirm_offline_shutdown", "restart_app", "install_app_update",
    "paratext_add_root", "paratext_remove_root",
    "paratext_read_file", "paratext_hash_file", "paratext_write_book", "paratext_write_notes",
    "local_folder_list", "local_folder_read", "local_folder_write",
  ]

  const calls = []
  const record = (cmd, outcome, detail) => {
    if (calls.length >= MAX_CALLS) calls.shift()
    calls.push(detail === undefined ? { cmd, outcome } : { cmd, outcome, detail })
  }

  // Callbacks and events, as @tauri-apps/api expects them (same contract as its
  // own `mocks` module): `listen` hands over a callback id and gets it back as
  // the event id; a delivered event is `{ event, id, payload }`.
  const callbacks = new Map()
  const listeners = new Map()
  const transformCallback = (callback, once = false) => {
    const id = window.crypto.getRandomValues(new Uint32Array(1))[0]
    callbacks.set(id, (data) => {
      if (once) callbacks.delete(id)
      return callback && callback(data)
    })
    return id
  }
  const runCallback = (id, data) => callbacks.get(id)?.(data)
  const emit = (event, payload) => {
    for (const id of listeners.get(event) ?? []) runCallback(id, { event, id, payload })
  }

  const PLUGINS = {
    "plugin:event|listen": (args) => {
      if (!listeners.has(args.event)) listeners.set(args.event, new Set())
      listeners.get(args.event).add(args.handler)
      return { value: args.handler, detail: args.event }
    },
    "plugin:event|unlisten": (args) => {
      listeners.get(args.event)?.delete(args.eventId)
      return { value: null, detail: args.event }
    },
    "plugin:event|emit": (args) => {
      emit(args.event, args.payload)
      return { value: null, detail: args.event }
    },
    "plugin:event|emit_to": (args) => {
      emit(args.event, args.payload)
      return { value: null, detail: args.event }
    },
    "plugin:app|version": () => ({ value: VERSION }),
    "plugin:window|is_fullscreen": () => ({ value: false }),
    "plugin:window|start_dragging": () => ({ value: null }),
    // The system browser never opens; the URL is kept so a walk can read where a link points.
    "plugin:opener|open_url": (args) => ({ value: null, detail: args.url }),
    "plugin:dialog|open": () => ({ value: state.dialogOpen, detail: state.dialogOpen === null ? "cancelled" : "picked" }),
  }

  const refuse = (cmd, outcome, message) => {
    record(cmd, outcome)
    console.warn(`[desktop-shell] ${message}`)
    // The real shell rejects with a plain string too.
    return Promise.reject(`desktop-shell: ${message}`)
  }

  const invoke = async (cmd, args = {}) => {
    if (Object.hasOwn(PLUGINS, cmd)) {
      const { value, detail } = PLUGINS[cmd](args)
      record(cmd, "answered", detail)
      return value
    }
    if (Object.hasOwn(ANSWERED, cmd)) {
      record(cmd, "answered")
      return ANSWERED[cmd](args)
    }
    if (NATIVE.includes(cmd)) return refuse(cmd, "native", `"${cmd}" needs the native desktop app`)
    return refuse(cmd, "unknown", `"${cmd}" is not a command the emulated shell knows`)
  }

  window.__TAURI_INTERNALS__ = {
    invoke,
    transformCallback,
    runCallback,
    unregisterCallback: (id) => callbacks.delete(id),
    callbacks,
    convertFileSrc: (filePath, protocol = "asset") => `${protocol}://localhost/${encodeURIComponent(filePath)}`,
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (_event, id) => callbacks.delete(id) }
  // `isTauriRuntime()` looks for this global; e2e/tauri specs call `core.invoke` on it.
  window.__TAURI__ = { core: { invoke } }

  window.__AQUILLA_DESKTOP_SHELL__ = {
    emulated: true,
    version: VERSION,
    commands: { answered: Object.keys(ANSWERED), native: [...NATIVE], plugins: Object.keys(PLUGINS) },
    /** Every call the page made, oldest first: `{ cmd, outcome: "answered" | "native" | "unknown", detail? }`. */
    calls,
    /** The distinct commands the shell refused. Not empty = the screen asked for something only a real build has. */
    refused: () => {
      const seen = new Map()
      for (const call of calls) if (call.outcome !== "answered") seen.set(call.cmd, call.outcome)
      return Array.from(seen, ([cmd, outcome]) => ({ cmd, outcome }))
    },
    seed,
    /** Deliver a shell event to the page, e.g. `emit("connectivity://changed", { online: false })`. */
    emit,
  }
})()
