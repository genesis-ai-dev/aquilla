//! On-disk state machine under `<app data>/bundles/`.
//!
//! ```text
//! bundles/
//!   <version>/          extracted SPA (index.html at its root) + bundle.json {version, sha}
//!   staging/            in-progress downloads; wiped on every launch
//!   activation.json    durable multi-pointer transition, retained until healthy boot
//!   staged              pointer: version to apply on the next launch
//!   current             pointer: version being served (absent → embedded assets)
//!   previous            pointer: version to fall back to if `current` never boots
//!   pending             marker: `current` was just applied and has not yet called bundle_booted
//!   last_rollback       pointer: last version rolled back, so the SPA can tell the user
//!   quarantine.json     versions that never booted; never downloaded again
//! ```
//!
//! Pointers are written to a temp file and renamed so a crash mid-write leaves either the old
//! value or the new one, never a torn file. Pure `std::fs`, so it runs under `cargo test`.

pub(crate) mod release;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

const CONSENT: &str = ".activate-once";
const STAGED: &str = "staged";
const CURRENT: &str = "current";
const PREVIOUS: &str = "previous";
const PENDING: &str = "pending";
const LAST_ROLLBACK: &str = "last_rollback";
const QUARANTINE: &str = "quarantine.json";
const STAGING_DIR: &str = "staging";
const BUNDLE_META: &str = "bundle.json";

const JOURNAL: &str = "activation.json";

#[derive(Debug, PartialEq, Serialize, Deserialize)]
enum Phase {
    Preparing,
    Trying,
    WaitingForSpace,
    Recovering,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Transition {
    schema: u8,
    attempt: String,
    #[serde(deserialize_with = "Option::deserialize")]
    confirmed: Option<String>,
    candidate: String,
    phase: Phase,
}

impl Transition {
    fn new(confirmed: Option<String>, candidate: String, phase: Phase) -> Result<Self, String> {
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map_err(|e| e.to_string())?.as_nanos();
        let attempt = format!("{}-{nonce}", std::process::id());
        let value = Self { schema: 1, attempt, confirmed, candidate, phase };
        value.validate()?;
        Ok(value)
    }

    fn validate(&self) -> Result<(), String> {
        if self.schema != 1 || self.attempt.is_empty() || !valid_version(&self.candidate)
            || self.confirmed.as_ref().is_some_and(|v| !valid_version(v) || *v == self.candidate)
        {
            return Err("unsafe or unsupported activation journal".into());
        }
        Ok(())
    }
}

pub(super) fn valid_version(value: &str) -> bool {
    !value.is_empty() && value.len() <= 128 && !value.starts_with('.') && !value.ends_with('.')
        && value.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
        && !matches!(value.to_ascii_lowercase().as_str(), STAGING_DIR | CURRENT | PREVIOUS | PENDING |
            STAGED | LAST_ROLLBACK | JOURNAL | QUARANTINE)
        && !value.to_ascii_lowercase().ends_with(".tmp")
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BundleInfo {
    pub version: String,
    pub sha: String,
}

#[derive(Debug, Default, PartialEq)]
pub struct LaunchOutcome {
    /// Version that moved from `staged` to `current` on this launch.
    pub applied: Option<String>,
    /// Version that was `pending` from the last run and never booted.
    pub rolled_back: Option<String>,
}

pub struct BundleStore {
    root: PathBuf,
    // A pre-receipt tree stays available for verified file reuse and the
    // release sequence floor, but its JS cannot speak the new boot protocol.
    cache_only: Option<String>,
    #[cfg(test)]
    interrupt: std::sync::atomic::AtomicIsize,
}

impl BundleStore {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            cache_only: None,
            #[cfg(test)]
            interrupt: std::sync::atomic::AtomicIsize::new(-1),
        }
    }

    #[cfg(test)]
    fn checkpoint(&self) -> Result<(), String> {
        if self.interrupt.fetch_sub(1, std::sync::atomic::Ordering::Relaxed) == 0 {
            return Err("simulated interruption".into());
        }
        Ok(())
    }

    pub fn staging_dir(&self) -> PathBuf {
        self.root.join(STAGING_DIR)
    }

    pub fn version_dir(&self, version: &str) -> PathBuf {
        self.root.join(version)
    }

    pub(super) fn pending_launch(&self) -> Option<String> {
        let pending = self.read_pointer(PENDING)?;
        (self.current_version().as_ref() == Some(&pending)).then_some(pending)
    }

    pub fn current_version(&self) -> Option<String> {
        self.read_pointer(CURRENT)
    }

    pub(super) fn served_version(&self) -> Result<Option<String>, String> {
        let current = self.checked_pointer(CURRENT)?;
        Ok(current.filter(|version| Some(version) != self.cache_only.as_ref()))
    }

    pub(super) fn repair_sources(&self, installed: &str) -> Vec<PathBuf> {
        [Some(installed.to_owned()), self.read_pointer(PREVIOUS), self.staged_version()]
            .into_iter().flatten().map(|version| self.version_dir(&version)).collect()
    }

    pub fn staged_version(&self) -> Option<String> {
        self.read_pointer(STAGED)
    }

    pub fn last_rollback(&self) -> Option<String> {
        self.read_pointer(LAST_ROLLBACK)
    }

    /// The directory to serve from, or `None` when the embedded assets should be used.
    pub fn current_dir(&self) -> Result<Option<PathBuf>, String> {
        let Some(version) = self.served_version()? else { return Ok(None) };
        if !self.is_usable(&version) {
            return Err("selected desktop bundle is unavailable".into());
        }
        Ok(Some(self.version_dir(&version)))
    }

    pub fn info(&self, version: &str) -> Option<BundleInfo> {
        let raw = fs::read(self.version_dir(version).join(BUNDLE_META)).ok()?;
        serde_json::from_slice(&raw).ok()
    }

    pub fn can_switch(&self) -> bool {
        [PENDING, "activation.json"].iter().all(|name| matches!(self.root.join(name).try_exists(), Ok(false)))
    }

    pub fn is_quarantined(&self, version: &str) -> bool {
        self.quarantine().map(|list| list.iter().any(|v| v == version)).unwrap_or(true)
    }

    /// True when a bundle with this version is already current or staged, i.e. a manifest
    /// announcing it is not news.
    pub fn knows(&self, version: &str) -> bool {
        self.current_version().as_deref() == Some(version) || self.staged_version().as_deref() == Some(version)
    }

    /// Moves an extracted, verified tree into place and points `staged` at it, replacing any
    /// bundle already staged. `extracted_root` must be on the same filesystem (it is: it lives
    /// under `staging/`), so the rename is atomic.
    pub fn stage(&self, info: &BundleInfo, extracted_root: &Path) -> Result<(), String> {
        fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
        if !valid_version(&info.version) {
            return Err("unsafe bundle version".into());
        }
        for pointer in [CURRENT, PREVIOUS, STAGED, PENDING] {
            if self.checked_pointer(pointer)?.as_ref() == Some(&info.version) {
                return Err("refusing to replace a referenced bundle".into());
            }
        }
        let target = self.version_dir(&info.version);
        if target.exists() {
            if !target.symlink_metadata().is_ok_and(|m| m.is_dir()) || !target.join(BUNDLE_META).is_file() {
                return Err("refusing to replace an unknown directory".into());
            }
            fs::remove_dir_all(&target).map_err(|e| e.to_string())?;
        }
        // Write the metadata before publishing the directory. Even a crash
        // immediately after rename leaves a recognizable updater-owned tree.
        use std::io::Write;
        let meta = release::installed_metadata(info)?;
        let mut file = fs::File::create_new(extracted_root.join(BUNDLE_META)).map_err(|e| e.to_string())?;
        file.write_all(&meta).and_then(|_| file.sync_all()).map_err(|e| e.to_string())?;
        drop(file);
        fs::rename(extracted_root, &target).map_err(|e| format!("stage {}: {e}", info.version))?;
        let superseded = self.checked_pointer(STAGED)?;
        self.write_pointer(STAGED, &info.version)?;
        // A bundle that was waiting and never ran is dead weight once a newer one replaces it;
        // an app left open for days would otherwise keep one per release until the next launch.
        if let Some(old) = superseded.filter(|old| *old != info.version && !self.is_live(old)) {
            if let Err(err) = fs::remove_dir_all(self.version_dir(&old)) {
                log::warn!("[hot_bundle] could not remove superseded bundle {old}: {err}");
            }
        }
        Ok(())
    }

    /// `current` or `previous`: being served, or the rollback target.
    fn is_live(&self, version: &str) -> bool {
        [CURRENT, PREVIOUS].iter().any(|p| match self.checked_pointer(p) {
            Ok(selected) => selected.as_deref() == Some(version),
            Err(_) => true,
        })
    }

    // Only the dedicated update command may arm the next launch. An ordinary
    // close, watchdog restart or OS restart must never consent on its own.
    pub fn approve(&self, version: &str) -> Result<(), String> {
        if self.staged_version().as_deref() != Some(version) || !self.is_usable(version) {
            return Err("staged release changed".into());
        }
        let target = self.info(version).filter(|i| i.version == version).ok_or("missing release identity")?;
        self.write_atomic(CONSENT, &serde_json::to_vec(&target).map_err(|e| e.to_string())?)
    }

    pub fn launch_approved(&self) -> Result<LaunchOutcome, String> {
        let approved = match fs::read(self.root.join(CONSENT)) {
            Ok(bytes) => {
                self.clear_pointer(CONSENT)?;
                serde_json::from_slice::<BundleInfo>(&bytes).ok()
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.to_string()),
        };
        let allowed = approved.is_some_and(|target| {
            self.staged_version().as_ref() == Some(&target.version)
                && self.info(&target.version).as_ref() == Some(&target)
        });
        self.select_launch(allowed)
    }

    #[cfg(test)]
    pub fn launch(&self) -> Result<LaunchOutcome, String> {
        self.select_launch(true)
    }

    pub(super) fn select_launch(&self, allowed: bool) -> Result<LaunchOutcome, String> {
        fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
        if let Some(mut interrupted) = self.transition()? {
            // A completed recovery may have closed before reporting readiness.
            // Do not consume C until a later launch has confirmed A.
            return self.recover(&mut interrupted);
        }
        let current = self.checked_pointer(CURRENT)?;
        if let Some(candidate) = self.checked_pointer(PENDING)? {
            let confirmed = if current.as_ref() == Some(&candidate) {
                self.checked_pointer(PREVIOUS)?
            } else {
                current
            };
            let mut imported = Transition::new(confirmed, candidate, Phase::Trying)?;
            self.save_transition(&imported)?;
            return self.recover(&mut imported);
        }
        if let Some(active) = &current {
            if !self.is_usable(active) {
                return Err("confirmed desktop bundle is unavailable".into());
            }
        }

        let mut outcome = LaunchOutcome::default();
        if let Some(staged) = self.checked_pointer(STAGED)?.filter(|_| allowed) {
            if current.as_ref() == Some(&staged) || self.quarantine()?.contains(&staged) || !self.is_usable(&staged) {
                self.clear_pointer(STAGED)?;
            } else {
                let mut decision = Transition::new(current, staged.clone(), Phase::Preparing)?;
                // No live pointer changes until the confirmed selection is durable.
                self.save_transition(&decision)?;
                self.select(PREVIOUS, decision.confirmed.as_deref())?;
                self.write_pointer(PENDING, &staged)?;
                self.write_pointer(CURRENT, &staged)?;
                self.clear_pointer(STAGED)?;
                decision.phase = Phase::Trying;
                self.save_transition(&decision)?;
                outcome.applied = Some(staged);
            }
        }
        self.cleanup();
        Ok(outcome)
    }

    /// A space hold is neither confirmation nor evidence of a bad release.
    /// Called only for the current document under the boot lock.
    pub(super) fn storage_wait(&self, version: &str, waiting: bool) -> Result<(), String> {
        let Some(mut record) = self.transition()? else { return Ok(()) };
        if !matches!(record.phase, Phase::Trying | Phase::WaitingForSpace) {
            return Ok(());
        }
        if record.candidate != version || self.checked_pointer(CURRENT)?.as_deref() != Some(version)
            || self.checked_pointer(PENDING)?.as_deref() != Some(version) {
            return Err("desktop launch changed while checking storage".into());
        }
        let phase = if waiting { Phase::WaitingForSpace } else { Phase::Trying };
        if record.phase != phase {
            record.phase = phase;
            self.save_transition(&record)?;
        }
        Ok(())
    }

    /// Recheck the original verified candidate before continuing it. Consume
    /// the hold before serving any bytes so a later crash has no free retry.
    pub(super) fn resume_storage_wait(
        &self,
        verify: impl FnOnce(&str) -> Result<(), String>,
    ) -> Result<Option<LaunchOutcome>, String> {
        let Some(record) = self.transition()? else { return Ok(None) };
        if record.phase != Phase::WaitingForSpace { return Ok(None); }
        let version = record.candidate;
        if self.checked_pointer(CURRENT)?.as_ref() != Some(&version)
            || self.checked_pointer(PENDING)?.as_ref() != Some(&version)
            || !self.is_usable(&version) || self.quarantine()?.contains(&version) {
            return Err("cannot verify paused desktop launch".into());
        }
        verify(&version)?;
        let next = Transition::new(record.confirmed, version.clone(), Phase::Trying)?;
        self.save_transition(&next)?;
        Ok(Some(LaunchOutcome { applied: Some(version), rolled_back: None }))
    }

    fn recover(&self, decision: &mut Transition) -> Result<LaunchOutcome, String> {
        if decision.phase == Phase::WaitingForSpace {
            return Err("paused launch requires verification".into());
        }
        let failed = &decision.candidate;
        if let Some(version) = &decision.confirmed {
            if !self.is_usable(version) {
                return Err("confirmed recovery bundle is unavailable".into());
            }
        }
        // If preparation never finished, retry the candidate after successfully
        // booting the confirmed build. An I/O failure says nothing about its code.
        if decision.phase == Phase::Preparing && self.checked_pointer(STAGED)?.is_none() {
            self.write_pointer(STAGED, failed)?;
        }
        if decision.phase == Phase::Trying {
            self.add_to_quarantine(failed)?;
            self.write_pointer(LAST_ROLLBACK, failed)?;
        }
        if let Some(waiting) = self.checked_pointer(STAGED)? {
            if self.quarantine()?.contains(&waiting) {
                self.clear_pointer(STAGED)?;
            }
        }
        let rolled_back = (decision.phase == Phase::Trying).then(|| failed.clone());
        self.select(CURRENT, decision.confirmed.as_deref())?;
        self.clear_pointer(PREVIOUS)?;
        self.clear_pointer(PENDING)?;
        decision.phase = Phase::Recovering;
        self.save_transition(decision)?;
        self.cleanup();
        Ok(LaunchOutcome { applied: None, rolled_back })
    }

    /// Commit only after the corresponding selection has reached the window.
    /// The journal is cleared last so an interrupted acknowledgement is safe.
    pub fn booted(&self) -> Result<(), String> {
        let Some(decision) = self.transition()? else { return Ok(()) };
        let expected = match decision.phase {
            Phase::Preparing | Phase::WaitingForSpace => return Err("incomplete desktop activation".into()),
            Phase::Trying => Some(decision.candidate),
            Phase::Recovering => decision.confirmed,
        };
        if self.checked_pointer(CURRENT)? != expected {
            return Err("desktop activation changed".into());
        }
        self.clear_pointer(PENDING)?;
        self.clear_pointer(JOURNAL)
    }

    fn select(&self, pointer: &str, version: Option<&str>) -> Result<(), String> {
        match version {
            Some(version) => self.write_pointer(pointer, version),
            None => self.clear_pointer(pointer),
        }
    }

    fn transition(&self) -> Result<Option<Transition>, String> {
        let Some(bytes) = self.read_optional(JOURNAL)? else { return Ok(None) };
        let value: Transition = serde_json::from_slice(&bytes).map_err(|e| format!("invalid activation journal: {e}"))?;
        value.validate()?;
        Ok(Some(value))
    }

    fn save_transition(&self, value: &Transition) -> Result<(), String> {
        value.validate()?;
        self.write_atomic(JOURNAL, &serde_json::to_vec(value).map_err(|e| e.to_string())?)
    }

    fn is_usable(&self, version: &str) -> bool {
        let dir = self.version_dir(version);
        dir.symlink_metadata().is_ok_and(|m| m.is_dir())
            && dir.join("index.html").symlink_metadata().is_ok_and(|m| m.is_file())
            && self.info(version).is_some_and(|info| info.version == version)
    }

    fn quarantine(&self) -> Result<Vec<String>, String> {
        let Some(bytes) = self.read_optional(QUARANTINE)? else { return Ok(Vec::new()) };
        serde_json::from_slice(&bytes).map_err(|e| format!("invalid quarantine: {e}"))
    }

    fn add_to_quarantine(&self, version: &str) -> Result<(), String> {
        let mut list = self.quarantine()?;
        if !list.iter().any(|v| v == version) {
            list.push(version.to_string());
        }
        let raw = serde_json::to_vec(&list).map_err(|e| e.to_string())?;
        self.write_atomic(QUARANTINE, &raw)
    }

    // Cleanup is never part of the activation decision.
    fn cleanup(&self) {
        if let Err(err) = self.prune() {
            log::warn!("[hot_bundle] deferred cleanup: {err}");
        }
    }

    /// Keep the confirmed build and any separate candidate awaiting recovery.
    fn prune(&self) -> Result<(), String> {
        let keep = [self.checked_pointer(CURRENT)?, self.checked_pointer(PREVIOUS)?, self.checked_pointer(STAGED)?];
        for entry in fs::read_dir(&self.root).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            if !entry.file_type().map_err(|e| e.to_string())?.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if keep.iter().flatten().any(|v| v == &name)
                || (name != STAGING_DIR && (!valid_version(&name) || !path.join(BUNDLE_META).is_file())) {
                continue;
            }
            #[cfg(test)]
            self.checkpoint()?;
            if let Err(err) = fs::remove_dir_all(&path) {
                log::warn!("[hot_bundle] could not remove {}: {err}", path.display());
            }
            #[cfg(test)]
            self.checkpoint()?;
        }
        Ok(())
    }

    fn read_optional(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        match fs::read(self.root.join(name)) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("read {name}: {e}")),
        }
    }

    fn checked_pointer(&self, name: &str) -> Result<Option<String>, String> {
        let Some(bytes) = self.read_optional(name)? else { return Ok(None) };
        let value = std::str::from_utf8(&bytes).map_err(|e| e.to_string())?.trim();
        if !valid_version(value) { return Err(format!("invalid pointer: {name}")); }
        Ok(Some(value.to_owned()))
    }

    fn read_pointer(&self, name: &str) -> Option<String> {
        self.checked_pointer(name).ok().flatten()
    }

    fn write_pointer(&self, name: &str, value: &str) -> Result<(), String> {
        self.write_atomic(name, value.as_bytes())
    }

    fn clear_pointer(&self, name: &str) -> Result<(), String> {
        match fs::remove_file(self.root.join(name)) {
            Ok(()) => {
                #[cfg(test)]
                self.checkpoint()?;
                self.sync_directory()
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("clear {name}: {e}")),
        }
    }

    fn write_atomic(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        let tmp = self.root.join(format!("{name}.tmp"));
        use std::io::Write;
        self.clear_pointer(&format!("{name}.tmp"))?;
        let mut file = fs::File::create_new(&tmp).map_err(|e| format!("create {name}: {e}"))?;
        #[cfg(test)]
        self.checkpoint()?;
        file.write_all(bytes).map_err(|e| format!("write {name}: {e}"))?;
        #[cfg(test)]
        self.checkpoint()?;
        file.sync_all().map_err(|e| format!("sync {name}: {e}"))?;
        #[cfg(test)]
        self.checkpoint()?;
        drop(file);
        fs::rename(&tmp, self.root.join(name)).map_err(|e| format!("commit {name}: {e}"))?;
        #[cfg(test)]
        self.checkpoint()?;
        self.sync_directory()
    }

    fn sync_directory(&self) -> Result<(), String> {
        #[cfg(unix)]
        fs::File::open(&self.root).and_then(|dir| dir.sync_all()).map_err(|e| e.to_string())?;
        #[cfg(test)]
        self.checkpoint()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, BundleStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = BundleStore::new(dir.path().join("bundles"));
        (dir, store)
    }

    /// Simulates a finished download: an extracted tree in `staging/` handed to `stage`.
    fn stage(store: &BundleStore, version: &str) {
        let extracted = store.staging_dir().join(version).join("root");
        fs::create_dir_all(&extracted).unwrap();
        fs::write(extracted.join("index.html"), version).unwrap();
        store
            .stage(&BundleInfo { version: version.into(), sha: format!("sha-{version}") }, &extracted)
            .unwrap();
    }

    #[test]
    fn ordinary_launch_keeps_the_candidate_until_specific_approval() {
        let (_d, s) = store();
        stage(&s,"A");
        assert_eq!(s.launch_approved().unwrap().applied,None);
        assert!(s.is_usable("A"));
        s.approve("A").unwrap();
        stage(&s,"B");
        assert_eq!(s.launch_approved().unwrap().applied,None);
        assert!(s.approve("A").is_err());
        s.approve("B").unwrap();
        assert_eq!(s.launch_approved().unwrap().applied.as_deref(),Some("B"));
        assert!(!s.root.join(CONSENT).exists());
    }

    #[test]
    fn quit_during_storage_wait_requires_fresh_verification_and_does_not_quarantine() {
        let (_d, s) = store();
        stage(&s, "A");
        s.launch().unwrap();
        s.booted().unwrap();
        stage(&s, "B");
        s.launch().unwrap();
        assert!(s.storage_wait("A", true).is_err());
        s.storage_wait("B", true).unwrap();
        assert!(s.booted().is_err());
        let old = s.transition().unwrap().unwrap().attempt;
        let reopened = BundleStore::new(s.root.clone());
        assert!(reopened.launch().is_err());
        assert!(reopened.resume_storage_wait(|_| Err("tamper".into())).is_err());
        assert_eq!(reopened.transition().unwrap().unwrap().attempt, old);
        assert!(!reopened.is_quarantined("B"));
        let resumed = reopened.resume_storage_wait(|v| { assert_eq!(v,"B"); Ok(()) }).unwrap().unwrap();
        assert_eq!(resumed.applied.as_deref(), Some("B"));
        assert_ne!(reopened.transition().unwrap().unwrap().attempt, old);
        assert!(reopened.resume_storage_wait(|_| panic!()).unwrap().is_none());
        reopened.booted().unwrap();
        assert_eq!(reopened.current_version().as_deref(), Some("B"));
        assert!(reopened.version_dir("A").is_dir());
    }

    #[test]
    fn cleared_storage_wait_never_excuses_a_later_boot_failure() {
        let (_d, s) = store();
        stage(&s, "B");
        s.launch().unwrap();
        s.storage_wait("B", true).unwrap();
        s.storage_wait("B", false).unwrap();
        assert!(s.resume_storage_wait(|_| panic!()).unwrap().is_none());
        assert_eq!(s.launch().unwrap().rolled_back.as_deref(), Some("B"));
    }

    #[test]
    fn stage_apply_boot_keeps_the_bundle() {
        let (_d, s) = store();
        assert_eq!(s.launch().unwrap(), LaunchOutcome::default());
        assert_eq!(s.current_dir().unwrap(), None, "fresh install serves embedded assets");

        stage(&s, "2026.11.05.01");
        assert_eq!(s.staged_version().as_deref(), Some("2026.11.05.01"));
        assert!(s.knows("2026.11.05.01"));
        assert_eq!(s.info("2026.11.05.01").unwrap().sha, "sha-2026.11.05.01");

        // Next launch: staged becomes current and is pending until the SPA reports in.
        let out = s.launch().unwrap();
        assert_eq!(out.applied.as_deref(), Some("2026.11.05.01"));
        assert_eq!(s.current_version().as_deref(), Some("2026.11.05.01"));
        assert_eq!(s.staged_version(), None);
        assert!(s.root.join(PENDING).exists());
        assert!(!s.staging_dir().exists(), "staging is wiped on launch");

        s.booted().unwrap();
        assert!(!s.root.join(PENDING).exists());

        // A clean relaunch changes nothing.
        assert_eq!(s.launch().unwrap(), LaunchOutcome::default());
        assert_eq!(s.current_dir().unwrap(), Some(s.version_dir("2026.11.05.01")));
    }

    /// The user restarts once and lands on the newest release, not on each one in between.
    #[test]
    fn a_newer_bundle_replaces_the_one_waiting_so_one_restart_reaches_the_latest() {
        let (_d, s) = store();
        stage(&s, "v1");
        s.launch().unwrap();
        s.booted().unwrap();

        stage(&s, "v2");
        stage(&s, "v3");
        assert_eq!(s.staged_version().as_deref(), Some("v3"));
        assert!(!s.version_dir("v2").exists(), "the superseded bundle is removed at once");

        assert_eq!(s.launch().unwrap().applied.as_deref(), Some("v3"));
        assert_eq!(s.current_version().as_deref(), Some("v3"));
        assert_eq!(s.staged_version(), None, "nothing is left to prompt for");
        // Rollback still targets what was actually running, not the skipped release.
        assert_eq!(s.read_pointer(PREVIOUS).as_deref(), Some("v1"));
    }

    /// Production can be rolled back to a release this device still runs or keeps as its
    /// fallback; replacing the waiting bundle must not delete either.
    #[test]
    fn replacing_the_waiting_bundle_never_removes_the_running_or_fallback_one() {
        let (_d, s) = store();
        stage(&s, "v1");
        s.launch().unwrap();
        s.booted().unwrap();
        stage(&s, "v2");
        s.launch().unwrap();
        s.booted().unwrap();

        // `staged` points at the fallback (v1), then a newer bundle arrives.
        s.write_pointer(STAGED, "v1").unwrap();
        stage(&s, "v3");
        assert!(s.version_dir("v1").exists(), "previous survives");
        assert!(s.version_dir("v2").exists(), "current survives");
    }

    #[test]
    fn a_bundle_that_never_boots_is_rolled_back_and_quarantined() {
        let (_d, s) = store();
        stage(&s, "v1");
        s.launch().unwrap();
        s.booted().unwrap();

        stage(&s, "v2");
        assert_eq!(s.launch().unwrap().applied.as_deref(), Some("v2"));
        // ...the SPA never calls bundle_booted; the user relaunches.
        let out = s.launch().unwrap();
        assert_eq!(out.rolled_back.as_deref(), Some("v2"));
        assert_eq!(s.current_version().as_deref(), Some("v1"));
        assert_eq!(s.last_rollback().as_deref(), Some("v2"));
        assert!(s.is_quarantined("v2"));
        assert!(!s.version_dir("v2").exists(), "quarantined bundle is removed from disk");
        assert!(!s.root.join(PENDING).exists());

        // The quarantined version is refused even if it gets staged again.
        stage(&s, "v2");
        assert_eq!(s.launch().unwrap(), LaunchOutcome::default());
        assert_eq!(s.current_version().as_deref(), Some("v1"));
        assert!(!s.version_dir("v2").exists());
    }

    #[test]
    fn rollback_with_no_previous_falls_back_to_embedded() {
        let (_d, s) = store();
        stage(&s, "v1");
        s.launch().unwrap();
        assert_eq!(s.launch().unwrap().rolled_back.as_deref(), Some("v1"));
        assert_eq!(s.current_version(), None);
        assert_eq!(s.current_dir().unwrap(), None);
    }

    #[test]
    fn at_most_two_versions_survive_on_disk() {
        let (_d, s) = store();
        for v in ["v1", "v2", "v3"] {
            stage(&s, v);
            s.launch().unwrap();
            s.booted().unwrap();
        }
        assert!(!s.version_dir("v1").exists());
        assert!(s.version_dir("v2").exists());
        assert!(s.version_dir("v3").exists());
        assert_eq!(s.current_version().as_deref(), Some("v3"));
    }

    #[test]
    fn pointer_values_that_could_escape_the_root_are_ignored() {
        let (_d, s) = store();
        fs::create_dir_all(&s.root).unwrap();
        fs::write(s.root.join(CURRENT), "../../etc").unwrap();
        assert_eq!(s.current_version(), None);
    }

    fn confirmed_a() -> (tempfile::TempDir, BundleStore) {
        let (dir, s) = store();
        stage(&s, "A");
        s.launch().unwrap();
        s.booted().unwrap();
        stage(&s, "B");
        (dir, s)
    }

    #[test]
    fn preparation_faults_never_lose_the_confirmed_build() {
        for name in [JOURNAL, PREVIOUS, PENDING, CURRENT] {
            let (_dir, s) = confirmed_a();
            let fault = s.root.join(format!("{name}.tmp"));
            fs::create_dir(&fault).unwrap();
            assert!(s.launch().is_err());
            assert_eq!(s.current_version().as_deref(), Some("A"));
            assert!(s.version_dir("A").is_dir());
            fs::remove_dir(fault).unwrap();
            let restarted = BundleStore::new(s.root.clone());
            if name != JOURNAL {
                assert!(restarted.launch().unwrap().applied.is_none());
                assert_eq!(restarted.current_version().as_deref(), Some("A"));
                restarted.booted().unwrap();
            }
            assert_eq!(restarted.launch().unwrap().applied.as_deref(), Some("B"));
            restarted.booted().unwrap();
        }
    }

    #[test]
    fn interrupted_recovery_is_retried_before_a_newer_candidate() {
        for name in [JOURNAL, CURRENT, LAST_ROLLBACK, QUARANTINE] {
            let (dir, s) = confirmed_a();
            let edits = dir.path().join("profile");
            fs::write(&edits, "gen 7; pending event 37").unwrap();
            s.launch().unwrap();
            stage(&s, "C");
            let fault = s.root.join(format!("{name}.tmp"));
            fs::create_dir(&fault).unwrap();
            for _ in 0..2 {
                assert!(s.launch().is_err());
                assert!(s.version_dir("A").is_dir());
                assert!(s.version_dir("C").is_dir());
            }
            fs::remove_dir(fault).unwrap();
            let s = BundleStore::new(s.root.clone());
            for _ in 0..2 {
                assert!(s.launch().unwrap().applied.is_none());
                assert_eq!(s.current_version().as_deref(), Some("A"));
                assert_eq!(s.staged_version().as_deref(), Some("C"));
            }
            assert!(s.is_quarantined("B"));
            s.booted().unwrap();
            assert_eq!(s.launch().unwrap().applied.as_deref(), Some("C"));
            s.booted().unwrap();
            assert_eq!(fs::read_to_string(edits).unwrap(), "gen 7; pending event 37");
        }
    }

    #[test]
    fn journal_wins_after_pointer_loss_or_interruption_during_confirmation() {
        let (_dir, s) = confirmed_a();
        s.launch().unwrap();
        s.clear_pointer(PENDING).unwrap();
        s.clear_pointer(PREVIOUS).unwrap();
        s.launch().unwrap();
        assert_eq!(s.current_version().as_deref(), Some("A"));
        assert!(s.is_quarantined("B"));
    }

    #[test]
    fn interrupted_preparation_after_pointer_switch_restores_a_without_condemning_b() {
        let (_dir, s) = confirmed_a();
        s.save_transition(&Transition::new(Some("A".into()), "B".into(), Phase::Preparing).unwrap()).unwrap();
        s.write_pointer(CURRENT, "B").unwrap();
        s.clear_pointer(STAGED).unwrap();
        assert!(s.booted().is_err());
        s.launch().unwrap();
        assert_eq!(s.current_version().as_deref(), Some("A"));
        assert_eq!(s.staged_version().as_deref(), Some("B"));
        assert!(!s.is_quarantined("B"));
    }

    #[test]
    fn legacy_pending_is_imported_before_recovery() {
        let (_dir, s) = confirmed_a();
        s.launch().unwrap();
        s.clear_pointer(JOURNAL).unwrap();
        s.launch().unwrap();
        assert_eq!(s.current_version().as_deref(), Some("A"));
        assert!(s.is_quarantined("B"));
    }

    #[test]
    fn unreadable_state_never_implicitly_selects_embedded_or_prunes() {
        let (_dir, s) = confirmed_a();
        for raw in ["{", r#"{"schema":1,"attempt":"x","candidate":"B","phase":"Trying"}"#] {
            fs::write(s.root.join(JOURNAL), raw).unwrap();
            assert!(s.launch().is_err());
            assert!(s.version_dir("A").is_dir());
            assert!(s.version_dir("B").is_dir());
        }
        s.clear_pointer(JOURNAL).unwrap();
        for invalid in ["..", ".", "staging", "pending.tmp", "/outside", "a\\b"] {
            fs::write(s.root.join(STAGED), invalid).unwrap();
            assert!(s.launch().is_err(), "{invalid}");
        }
        assert_eq!(s.current_version().as_deref(), Some("A"));
    }

    #[test]
    fn reopen_after_each_filesystem_boundary() {
        use std::sync::atomic::Ordering;
        for recovering in [false, true] {
            let mut cuts = 0;
            for cut in 0..80 {
                let (_dir, store) = confirmed_a();
                if recovering {
                    store.launch().unwrap();
                    stage(&store, "C");
                }
                store.interrupt.store(cut, Ordering::Relaxed);
                let result = store.launch();
                if store.interrupt.load(Ordering::Relaxed) >= 0 {
                    assert!(result.is_ok());
                    break;
                }
                cuts += 1;
                let journal_exists = store.root.join(JOURNAL).exists();
                assert!(store.version_dir("A").join("index.html").is_file());
                if recovering {
                    assert!(store.version_dir("C").is_dir());
                }
                let reopened = BundleStore::new(store.root.clone());
                let outcome = reopened.launch().unwrap();
                if recovering || journal_exists {
                    assert_eq!(outcome.applied, None, "cut {cut}");
                    assert_eq!(reopened.current_version().as_deref(), Some("A"), "cut {cut}");
                } else {
                    // No journal was committed and no pointer changed. A normal
                    // retry may now start B, but it must still be unconfirmed.
                    assert_eq!(outcome.applied.as_deref(), Some("B"));
                    assert_eq!(reopened.transition().unwrap().unwrap().phase, Phase::Trying);
                }
                if recovering {
                    assert!(reopened.is_quarantined("B"));
                    assert_eq!(reopened.staged_version().as_deref(), Some("C"));
                }
            }
            println!("recovery={recovering}, interruption boundaries tested={cuts}");
            assert!((20..80).contains(&cuts), "unexpected checkpoint coverage: {cuts}");
        }
    }

    #[test]
    fn confirmation_is_atomic_across_all_delete_boundaries() {
        for cut in 0..4 {
            let (_dir, store) = confirmed_a();
            store.launch().unwrap();
            store.interrupt.store(cut, std::sync::atomic::Ordering::Relaxed);
            assert!(store.booted().is_err());
            let committed = !store.root.join(JOURNAL).exists();
            let restarted = BundleStore::new(store.root.clone());
            restarted.launch().unwrap();
            assert_eq!(restarted.current_version().as_deref(), Some(if committed { "B" } else { "A" }));
        }
    }
}
