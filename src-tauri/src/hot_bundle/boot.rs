//! A one-shot receipt for the current main document. A reload rotates it even
//! if the URL, version and commit did not change.
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BootProof {
    attempt: String,
    version: String,
    digest: String,
}

#[derive(Default)]
pub struct BootGuard {
    document: u64,
    issued: Option<BootProof>,
    pub(super) confirmed: bool,
}

impl BootGuard {
    pub fn reset(&mut self) {
        self.document = self.document.wrapping_add(1);
        self.issued = None;
        self.confirmed = false;
    }

    fn awaiting_mount(&self, document: u64) -> bool {
        self.document == document && self.issued.is_none() && !self.confirmed
    }

    pub fn issue(
        &mut self,
        window: &str,
        version: &str,
        digest: String,
    ) -> Result<BootProof, String> {
        if window != "main" || self.confirmed {
            return Err("no boot confirmation expected".into());
        }
        if let Some(issued) = &self.issued {
            if issued.version != version || issued.digest != digest {
                return Err("boot target changed".into());
            }
            return Ok(issued.clone());
        }
        let mut nonce = [0; 32];
        getrandom::fill(&mut nonce).map_err(|e| e.to_string())?;
        let proof = BootProof {
            attempt: hex::encode(nonce),
            version: version.into(),
            digest,
        };
        self.issued = Some(proof.clone());
        Ok(proof)
    }

    pub fn validate(
        &self,
        window: &str,
        proof: Option<&BootProof>,
        version: &str,
        digest: &str,
    ) -> Result<(), String> {
        let Some(issued) = &self.issued else {
            return Err("no outstanding boot confirmation".into());
        };
        if window != "main"
            || Some(issued) != proof
            || issued.version != version
            || issued.digest != digest
        {
            return Err("stale or mismatched boot confirmation".into());
        }
        Ok(())
    }

    pub fn confirm(
        &mut self,
        window: &str,
        proof: Option<&BootProof>,
        version: &str,
        digest: &str,
        commit: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        self.validate(window, proof, version, digest)?;
        commit()?;
        self.issued = None;
        self.confirmed = true;
        Ok(())
    }
}

// A navigation callback can precede a blank page. Only advise on an actual
// trial launch. A receipt means React started, even if replay takes hours.
// Never reload, change pointers, or infer a failed migration from elapsed time.
pub(super) fn watch_mount(app: &tauri::AppHandle) {
    use tauri::Manager;
    use tauri_plugin_dialog::DialogExt;

    let state = app.state::<super::HotBundleState>();
    let Ok(guard) = state.boot.lock() else { return };
    let document = guard.document;
    drop(guard);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(90)).await;
        let state = app.state::<super::HotBundleState>();
        let waiting = || {
            state
                .boot
                .lock()
                .is_ok_and(|guard| guard.awaiting_mount(document))
        };
        if !waiting() {
            return;
        }
        let Ok(store) = state.store() else { return };
        let Some(version) = store.pending_launch() else {
            return;
        };
        if !super::declares_feature(&store.version_dir(&version), "verified-boot-v1") {
            return;
        }
        while waiting() {
            let Some(window) = app.get_webview_window("main") else {
                return;
            };
            if window.is_focused().unwrap_or(false) {
                let _ = app.run_on_main_thread(move || {
                    let state = window.state::<super::HotBundleState>();
                    if window.is_focused().unwrap_or(false)
                        && state.boot.lock().is_ok_and(|guard| guard.awaiting_mount(document))
                    {
                        window.dialog()
                            .message("Aquilla is taking longer than expected to start. If the window stays blank, quit and reopen Aquilla. If you see progress, let it finish.")
                            .show(|_| {});
                    }
                });
                return;
            }
            tokio::time::sleep(std::time::Duration::from_secs(10)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mount_notice_expires_on_receipt_confirmation_or_navigation() {
        let mut guard = BootGuard::default();
        guard.reset();
        let first = guard.document;
        assert!(guard.awaiting_mount(first));
        let proof = guard.issue("main", "A", "hash".into()).unwrap();
        assert!(!guard.awaiting_mount(first));
        guard
            .confirm("main", Some(&proof), "A", "hash", || Ok(()))
            .unwrap();
        assert!(!guard.awaiting_mount(first));
        guard.reset();
        assert!(!guard.awaiting_mount(first));
        assert!(guard.awaiting_mount(guard.document));
    }

    #[test]
    fn only_the_current_window_attempt_and_bytes_can_commit_once() {
        let mut guard = BootGuard::default();
        assert!(guard.issue("about", "A", "hash".into()).is_err());
        let first = guard.issue("main", "A", "hash".into()).unwrap();
        guard.reset();
        let second = guard.issue("main", "A", "hash".into()).unwrap();
        assert_ne!(first, second);
        guard.validate("main", Some(&second), "A", "hash").unwrap();
        assert!(!guard.confirmed);
        for (label, proof, version, digest) in [
            ("main", None, "A", "hash"),
            ("main", Some(&first), "A", "hash"),
            ("about", Some(&second), "A", "hash"),
            ("main", Some(&second), "B", "hash"),
            ("main", Some(&second), "A", "changed"),
        ] {
            assert!(guard
                .confirm(label, proof, version, digest, || panic!("invalid commit"))
                .is_err());
        }
        assert!(guard
            .confirm("main", Some(&second), "A", "hash", || Err("full".into()))
            .is_err());
        guard
            .confirm("main", Some(&second), "A", "hash", || Ok(()))
            .unwrap();
        assert!(guard
            .confirm("main", Some(&second), "A", "hash", || panic!("duplicate"))
            .is_err());
        assert!(guard.issue("main", "A", "hash".into()).is_err());
    }
}
