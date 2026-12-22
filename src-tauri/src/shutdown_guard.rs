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
pub fn restart_app(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, ShutdownGuardState>,
    confirmed_version: Option<String>,
) -> Result<(), String> {
    if let Some(version) = confirmed_version {
        prepare_update(&state, &window, || crate::hot_bundle::approve_update(&app, &version))?;
        app.restart();
    }
    exit_after_handshake(&app, &state, |app| app.restart());
    Ok(())
}

/// The main document already completed durable shutdown. This path never
/// treats the ordinary six-second quit timeout as an affirmative response.
pub fn prepare_update(
    state: &ShutdownGuardState,
    window: &tauri::WebviewWindow,
    prepare: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let windows = window.app_handle().webview_windows();
    prepare_for_windows(state, window.label(), windows.keys().map(String::as_str), prepare)
}

fn prepare_for_windows<'a>(
    state: &ShutdownGuardState,
    label: &str,
    windows: impl IntoIterator<Item = &'a str>,
    prepare: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    // Only the initiating document flushed its store. The embedded About
    // page cannot edit data. Treat every other window as a possible writer.
    let mut main_open = false;
    for open in windows {
        match open {
            "main" => main_open = true,
            crate::about::WINDOW_LABEL => (),
            _ => return Err("another window may have unsaved work".into()),
        }
    }
    if !main_open || label != "main" || !claim_shutdown(&state.exiting) {
        return Err("update requires an idle main window".into());
    }
    // Only the caller that acquired this claim may release it. A failed
    // installation must leave the next ordinary close protected.
    if let Err(error) = prepare() {
        state.exiting.store(false, Ordering::SeqCst);
        return Err(error);
    }
    Ok(())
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

/// Register as `App::run`'s callback. Covers Cmd+Q / app-level quit, which
/// doesn't always route through a window's `CloseRequested` first.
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
    fn update_requires_the_main_document_and_no_other_writer() {
        let guard = ShutdownGuardState::new();
        for windows in [&[][..], &["about"], &["main", "editor"], &["hidden", "main", "about"]] {
            assert!(prepare_for_windows(&guard, "main", windows.iter().copied(), || panic!()).is_err());
            assert!(!guard.exiting.load(Ordering::SeqCst));
        }
        prepare_for_windows(&guard, "main", ["about", "main"], || Ok(())).unwrap();
        assert!(guard.exiting.load(Ordering::SeqCst));
    }

    #[test]
    fn failed_install_allows_retry_without_releasing_another_claim() {
        let guard = ShutdownGuardState::new();
        assert!(prepare_for_windows(&guard, "about", ["main", "about"], || panic!()).is_err());
        let failure = prepare_for_windows(&guard, "main", ["main"], || Err("disk full".into()));
        assert_eq!(failure.unwrap_err(), "disk full");
        assert!(!guard.exiting.load(Ordering::SeqCst));
        prepare_for_windows(&guard, "main", ["main"], || Ok(())).unwrap();
        assert!(prepare_for_windows(&guard, "main", ["main"], || panic!()).is_err());
        assert!(guard.exiting.load(Ordering::SeqCst));
    }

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
}
