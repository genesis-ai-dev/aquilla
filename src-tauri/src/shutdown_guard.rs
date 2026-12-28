// Coordinates a graceful shutdown handshake with the webview before the
// Tauri process actually exits.
//
// Why: LiveStore's offline SQLite store (OPFS-backed) treats `store.commit()`
// as fire-and-forget from the caller's perspective — the write reaches the
// leader worker (and therefore OPFS) asynchronously. A plain window
// close/app quit kills the webview before that async hop completes, silently
// losing whatever was committed just before close (confirmed empirically: a
// commit immediately followed by an unguarded reload vanishes with no
// error). The fix is to hold up the close until the webview confirms
// `store.syncStatus().isSynced` and `store.shutdownPromise()` have both
// completed (see `src/lib/offline/shutdown.ts` and
// `src/components/OfflineShutdownGuard.tsx`).
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, Window, WindowEvent};
use tokio::sync::Notify;

const PREPARE_SHUTDOWN_EVENT: &str = "offline://prepare-shutdown";
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(6);
pub const QUIT_MENU_ID: &str = "aquilla-quit";

pub struct ShutdownGuardState {
    notify: Arc<Notify>,
    /// Flips true the first time either hook below starts the handshake.
    /// Shared between `handle_window_event` and `handle_run_event` so
    /// whichever fires first runs the handshake exactly once; every
    /// subsequent close/exit event (including the one `app_handle.exit()`
    /// itself triggers) is let through immediately instead of being
    /// prevented again.
    exiting: Arc<AtomicBool>,
}

impl ShutdownGuardState {
    pub fn new() -> Self {
        Self {
            notify: Arc::new(Notify::new()),
            exiting: Arc::new(AtomicBool::new(false)),
        }
    }
}

// True the first time this is called for a given `exiting` flag (the caller
// should run the shutdown handshake); false on every call after, including
// the exit that `begin_graceful_exit` itself triggers, which should be let
// through immediately rather than re-entering the handshake. Split out of
// `handle_window_event`/`handle_run_event` so the once-only guarantee is
// testable without a `Window`/`AppHandle`.
fn claim_shutdown(exiting: &AtomicBool) -> bool {
    !exiting.swap(true, Ordering::SeqCst)
}

/// Invoked by `OfflineShutdownGuard.tsx` once it has awaited
/// `shutdownOfflineStoreGracefully()` (or immediately, if no offline store
/// was ever booted this session).
#[tauri::command]
pub fn confirm_offline_shutdown(state: State<'_, ShutdownGuardState>) {
    state.notify.notify_one();
}

/// Invoked by `OfflineLeaderWatchdog.tsx` when the offline store's leader
/// worker has stopped persisting writes. A page reload can't fix every case:
/// WKWebView can leave an unloaded page's busy leader frozen, still holding
/// the OPFS files, until the WebContent process exits
/// (livestorejs/livestore#244). Runs the same save handshake as a quit, then
/// relaunches the app.
#[tauri::command]
pub fn restart_app(app: AppHandle, state: State<'_, ShutdownGuardState>) {
    exit_after_handshake(&app, &state, |app| app.restart());
}

/// False if a shutdown is already under way. `after` may never return (Windows `install()` exits).
pub fn exit_after_handshake<F>(app: &AppHandle, state: &ShutdownGuardState, after: F) -> bool
where
    F: FnOnce(&AppHandle) + Send + 'static,
{
    if !claim_shutdown(&state.exiting) {
        return false;
    }
    begin_graceful_exit(app, state.notify.clone(), after);
    true
}

fn begin_graceful_exit<F>(app: &AppHandle, notify: Arc<Notify>, after: F)
where
    F: FnOnce(&AppHandle) + Send + 'static,
{
    let app_handle = app.clone();
    if let Err(err) = app_handle.emit(PREPARE_SHUTDOWN_EVENT, ()) {
        log::warn!("[shutdown_guard] failed to emit {PREPARE_SHUTDOWN_EVENT}: {err}");
    }
    tauri::async_runtime::spawn(async move {
        if tokio::time::timeout(SHUTDOWN_TIMEOUT, notify.notified())
            .await
            .is_err()
        {
            log::warn!(
                "[shutdown_guard] webview did not confirm offline shutdown within {SHUTDOWN_TIMEOUT:?}; exiting anyway"
            );
        }
        // `exiting` is already claimed, so the exit this triggers passes
        // straight through the hooks below instead of re-running the handshake.
        after(&app_handle);
        app_handle.exit(0);
    });
}

/// Register via `Builder::on_window_event` (applies to all windows). Covers
/// the main window's close button / Cmd+W. Secondary windows (e.g. About) close
/// normally; guarding them would quit the whole app.
pub fn handle_window_event(window: &Window, event: &WindowEvent) {
    if window.label() != "main" {
        return;
    }
    if let WindowEvent::CloseRequested { api, .. } = event {
        let app = window.app_handle();
        let state = app.state::<ShutdownGuardState>();
        if !claim_shutdown(&state.exiting) {
            return;
        }
        api.prevent_close();
        begin_graceful_exit(app, state.notify.clone(), |_| {});
    }
}

/// Handles the custom macOS Quit menu item (`Cmd+Q` / App menu → Quit).
///
/// `PredefinedMenuItem::quit` binds directly to Cocoa's `terminate:` via
/// `muda`, which `tao` does not intercept with `applicationShouldTerminate:`:
/// pressing `Cmd+Q` kills the process without firing `CloseRequested` or
/// `ExitRequested`. A custom `MenuItem` with `CmdOrCtrl+Q` routes through
/// `on_menu_event` so `Cmd+Q` runs the same graceful shutdown handshake.
pub fn handle_menu_event(app: &AppHandle, id: &str) -> bool {
    if !is_quit_menu_id(id) {
        return false;
    }
    let state = app.state::<ShutdownGuardState>();
    exit_after_handshake(app, &state, |_| {});
    true
}

fn is_quit_menu_id(id: &str) -> bool {
    id == QUIT_MENU_ID
}

/// Register as `App::run`'s callback. Covers app-level exit requests
/// (`app.exit()` / last window destroyed) that do not route through a
/// window's `CloseRequested` first. macOS `Cmd+Q` / Quit menu is handled via
/// `handle_menu_event`.
pub fn handle_run_event(app: &AppHandle, event: RunEvent) {
    if let RunEvent::ExitRequested { api, .. } = event {
        let state = app.state::<ShutdownGuardState>();
        if !claim_shutdown(&state.exiting) {
            return;
        }
        api.prevent_exit();
        begin_graceful_exit(app, state.notify.clone(), |_| {});
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claim_shutdown_succeeds_exactly_once() {
        let exiting = AtomicBool::new(false);
        assert!(claim_shutdown(&exiting), "first caller should claim the handshake");
        assert!(!claim_shutdown(&exiting), "second caller must not re-enter it");
        assert!(!claim_shutdown(&exiting), "and neither should any caller after that");
    }

    #[test]
    fn claim_shutdown_on_already_exiting_flag_never_claims() {
        let exiting = AtomicBool::new(true);
        assert!(!claim_shutdown(&exiting));
    }

    #[test]
    fn quit_menu_id_matches_only_aquilla_quit() {
        assert!(is_quit_menu_id(QUIT_MENU_ID));
        assert!(!is_quit_menu_id("aquilla-about"));
        assert!(!is_quit_menu_id("quit"));
    }
}
