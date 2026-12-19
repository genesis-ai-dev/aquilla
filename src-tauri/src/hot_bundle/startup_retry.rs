//! Bound automatic storage retries across launches. A normal launch always gets
//! an immediate check. These markers can only delay a retry, never approve code.
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const FAST: [u64; 3] = [10, 60, 300];

fn marker(root: &Path, index: usize) -> PathBuf {
    root.join(format!(".bundle-storage-retry-{index}"))
}

pub(super) struct Budget {
    root: Option<PathBuf>,
    used: usize,
}

impl Budget {
    pub(super) fn load(root: Option<PathBuf>) -> Self {
        let used = root.as_ref().map_or(0, |dir| {
            (0..FAST.len())
                .rev()
                .find(|&i| fs::symlink_metadata(marker(dir, i)).is_ok())
                .map_or(0, |i| i + 1)
        });
        Self { root, used }
    }

    pub(super) fn delay(&self) -> Duration {
        let seed = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .subsec_nanos();
        let seconds = FAST.get(self.used).copied().unwrap_or(900);
        Duration::from_millis(seconds * 1000 + u64::from(seed) % (seconds * 100))
    }

    // Charge only after sleeping. If the profile itself is unavailable, the
    // in-process limit still applies. No writes after the three fast retries.
    pub(super) fn charge(&mut self) {
        if self.used < FAST.len() {
            if let Some(root) = &self.root {
                if let Ok(file) = fs::File::create_new(marker(root, self.used)) {
                    let _ = file.sync_all();
                }
            }
            self.used += 1;
        }
    }
}

pub(super) fn clear(root: &Path) {
    for i in 0..FAST.len() {
        let path = marker(root, i);
        if fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() == 0) {
            let _ = fs::remove_file(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automatic_retries_survive_relaunch_and_reset_on_success() {
        let dir = tempfile::tempdir().unwrap();
        let load = || Budget::load(Some(dir.path().into()));
        for seconds in [10, 60, 300, 900, 900] {
            let mut budget = load();
            let delay = budget.delay().as_millis();
            assert!((seconds * 1000..seconds * 1100).contains(&delay));
            budget.charge();
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 3);
        clear(dir.path());
        assert_eq!(load().used, 0);
    }

    #[test]
    fn unwritable_storage_still_backs_off_and_preserves_unknown_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = marker(dir.path(), 0);
        fs::write(&file, b"other").unwrap();
        let mut budget = Budget::load(Some(file.clone()));
        for _ in 0..10 {
            budget.charge();
        }
        assert_eq!(budget.used, 3);
        clear(dir.path());
        assert_eq!(fs::read(file).unwrap(), b"other");
    }
}
