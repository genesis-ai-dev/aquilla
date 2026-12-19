//! Same-origin webview reload. Disabled at compile time for customer builds
//! until compatible signed shells and storage handoff have been rehearsed.
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri_plugin_dialog::DialogExt;

use super::store::BundleStore;
use super::{declares_feature, HotBundleState};
use tauri::{Manager, State, WebviewWindow};

fn compatible(store: &BundleStore, version: &str, generation: u32) -> bool {
    if generation == 0
        || store.staged_version().as_deref() != Some(version)
        || store.is_quarantined(version)
        || !store.can_switch()
        || store
            .info(version)
            .is_none_or(|info| info.version != version)
    {
        return false;
    }
    let dir = store.version_dir(version);
    dir.join("index.html").is_file()
        && [
            "verified-boot-v1",
            "mac-titlebar-overlay",
            &format!("refresh-generation-{generation}"),
        ]
        .iter()
        .all(|feature| declares_feature(&dir, feature))
}

#[tauri::command]
pub fn can_refresh_bundle(
    window: WebviewWindow,
    state: State<'_, HotBundleState>,
    version: String,
    generation: u32,
) -> Result<bool, String> {
    if option_env!("AQUILLA_ENABLE_WEB_REFRESH") != Some("1") || window.label() != "main" {
        return Ok(false);
    }
    let mut grant = state.refresh.lock().map_err(|e| e.to_string())?;
    *grant = None;
    let store = state.store()?;
    if !state.boot.lock().map_err(|e| e.to_string())?.confirmed || !compatible(store, &version, generation) {
        return Ok(false);
    }
    *grant = store.info(&version).map(|info| (info, generation));
    Ok(grant.is_some())
}

/// Called only after the outgoing application has stopped its store and
/// rechecked queues. Never switch on window.reload() or on a failed preflight.
#[tauri::command]
pub fn refresh_bundle(
    window: WebviewWindow,
    state: State<'_, HotBundleState>,
    confirmed_version: String,
    transition: Option<crate::update_activity::Transition>,
) -> Result<(), String> {
    if option_env!("AQUILLA_ENABLE_WEB_REFRESH") != Some("1") || window.label() != "main" {
        return Err("refresh unavailable".into());
    }
    let _checking = state
        .checking
        .try_lock()
        .map_err(|_| "release check in progress")?;
    // Serialize approval consumption with navigation, including the last
    // target check. Release the lock before asking the webview to reload.
    let mut grant = state.refresh.lock().map_err(|e| e.to_string())?;
    let (approved, generation) = grant
        .take()
        .ok_or("missing refresh approval")?;
    let store = state.store()?;
    if approved.version != confirmed_version
        || store.info(&confirmed_version).as_ref() != Some(&approved)
        || !compatible(store, &confirmed_version, generation)
    {
        return Err("refresh target changed".into());
    }
    if !state.boot.lock().map_err(|e| e.to_string())?.confirmed {
        return Err("unconfirmed document".into());
    }
    let app = window.app_handle();
    let feed = super::store::release::Feed {
        url: &super::manifest_url(),
        key: &super::public_key().ok_or("missing signing key")?,
        embedded: &super::embedded_version(app),
    };
    feed.verify_waiting(store, &app.package_info().version.to_string())?;
    if app.webview_windows().len() != 1 { return Err("multiple open windows".into()); }
    if let Some(request) = transition {
        app.state::<crate::update_activity::Activity>().consume(request)?;
    }
    let mut root = state.serve_root.write().map_err(|e| e.to_string())?;
    let result = store.select_launch(true)?;
    if result.applied.as_ref() != Some(&confirmed_version) {
        return Err("desktop selection changed".into());
    }
    *root = Some(store.version_dir(&confirmed_version));
    let outgoing = state.navigation.load(Ordering::SeqCst);
    drop(root);
    drop(grant);
    watch_reload(window.clone(), outgoing, true);
    window.reload().map_err(|e| e.to_string())
}

// A successful reload request can still be cancelled by the webview. The
// outgoing store has already closed. Retry navigation once, never installation
// or selection. Even a slow boot cancels the retry as soon as navigation starts.
fn watch_reload(window: WebviewWindow, outgoing: u64, retry: bool) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let target = window.clone();
        // Check on the UI thread, including after the app resumes from sleep.
        // Start the second wait only after the first retry actually ran.
        let _ = window.run_on_main_thread(move || {
            if target.state::<HotBundleState>().navigation.load(Ordering::SeqCst) != outgoing {
                return;
            }
            if retry {
                if let Err(error) = target.reload() {
                    log::warn!("[hot_bundle] reload retry failed: {error}");
                }
                watch_reload(target, outgoing, false);
            } else {
                let state = target.state::<HotBundleState>();
                state.refresh_notice.store(true, Ordering::SeqCst);
                if take_notice(&state, target.is_focused().unwrap_or(false)) {
                    show_notice(&target);
                }
            }
        });
    });
}

// A background update must never bring an alert over another application.
// The timer and focus callback run on the UI thread. Navigation cancels the
// pending notice, and a focus event never issues another reload.
fn take_notice(state: &HotBundleState, focused: bool) -> bool {
    focused && state.refresh_notice.swap(false, Ordering::SeqCst)
}

fn show_notice(target: &WebviewWindow) {
    target.dialog()
        .message("Aquilla couldn’t refresh. Quit and reopen Aquilla to continue.")
        .show(|_| {});
}

pub(crate) fn on_focus(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != "main" || !matches!(event, tauri::WindowEvent::Focused(true)) {
        return;
    }
    let state = window.state::<HotBundleState>();
    if !state.refresh_notice.load(Ordering::SeqCst) {
        return;
    }
    if let Some(target) = window.app_handle().get_webview_window("main") {
        if take_notice(&state, target.is_focused().unwrap_or(false)) {
            show_notice(&target);
        }
    }
}

/// A new document must obtain its own approval, even on the same URL.
pub(crate) fn reset_document(state: &HotBundleState) {
    let mut grant = state.refresh.lock().unwrap_or_else(|error| error.into_inner());
    *grant = None;
    state.navigation.fetch_add(1, Ordering::SeqCst);
    state.refresh_notice.store(false, Ordering::SeqCst);
    if let Ok(mut boot) = state.boot.lock() {
        boot.reset();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hot_bundle::store::BundleInfo;
    use std::fs;

    #[test]
    fn cancelled_reload_notice_waits_for_focus_once_and_expires_on_navigation() {
        let state = HotBundleState::default();
        state.refresh_notice.store(true, Ordering::SeqCst);
        assert!(!take_notice(&state, false));
        assert!(take_notice(&state, true));
        assert!(!take_notice(&state, true));
        state.refresh_notice.store(true, Ordering::SeqCst);
        reset_document(&state);
        assert!(!take_notice(&state, true));
    }

    #[test]
    fn navigation_invalidates_the_outgoing_documents_approval() {
        let state = HotBundleState::default();
        *state.refresh.lock().unwrap() = Some((BundleInfo {
            version: "B".into(),
            sha: "commit".into(),
        }, 7));
        let outgoing = state.navigation.load(Ordering::SeqCst);
        reset_document(&state);
        assert_ne!(state.navigation.load(Ordering::SeqCst), outgoing);
        assert!(state.refresh.lock().unwrap().is_none());
    }

    #[test]
    fn refresh_requires_matching_generation_and_no_incomplete_launch() {
        let temp = tempfile::tempdir().unwrap();
        let store = BundleStore::new(temp.path().join("bundles"));
        let dir = temp.path().join("extracted");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("index.html"), "ok").unwrap();
        let target = BundleInfo {
            version: "B".into(),
            sha: "sha".into(),
        };
        store.stage(&target, &dir).unwrap();
        assert!(!compatible(&store, "B", 7));
        fs::write(
            store
                .version_dir("B")
                .join(super::super::SHELL_FEATURES_FILE),
            r#"["verified-boot-v1","mac-titlebar-overlay","refresh-generation-7"]"#,
        )
        .unwrap();
        assert!(!compatible(&store, "B", 6));
        assert!(!compatible(&store, "A", 7));
        assert!(compatible(&store, "B", 7));
        fs::write(temp.path().join("bundles/pending"), "old").unwrap();
        assert!(!compatible(&store, "B", 7));
    }
}
