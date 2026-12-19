//! The signed, fixed-width desktop web CalVer is the sequence. Native semver
//! does not order web releases. Never use local wall time or a CDN timestamp.
use super::{BundleStore, STAGED};
use crate::hot_bundle::{archive, manifest::Manifest};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

pub(crate) struct Feed<'a> {
    pub url: &'a str,
    pub key: &'a str,
    pub embedded: &'a str,
}

// Keep the format marker in bundle.json so losing both hidden files
// cannot turn a new installation into a legacy one.
pub(super) fn installed_metadata(info: &super::BundleInfo) -> Result<Vec<u8>, String> {
    let mut value = serde_json::to_value(info).map_err(|e| e.to_string())?;
    value["receipt_format"] = 1.into();
    serde_json::to_vec(&value).map_err(|e| e.to_string())
}

fn sequence(version: &str) -> bool {
    let b = version.as_bytes();
    if b.len() != 13
        || !b.starts_with(b"20")
        || !b.iter().enumerate().all(|(i, c)| {
            if matches!(i, 4 | 7 | 10) {
                *c == b'.'
            } else {
                c.is_ascii_digit()
            }
        })
    {
        return false;
    }
    let pair = |i: usize| (b[i] - b'0') * 10 + b[i + 1] - b'0';
    let days = match pair(5) {
        2 if pair(2) % 4 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => return false,
    };
    (1..=days).contains(&pair(8))
}

impl Feed<'_> {
    fn receipt(&self) -> String {
        format!(
            ".highest-{}",
            hex::encode(Sha256::digest(self.url.as_bytes()))
        )
    }

    fn validate(&self, release: &Manifest) -> Result<(), String> {
        release.verify_signature(self.key)?;
        let base = self
            .url
            .strip_suffix("/latest.json")
            .ok_or("invalid feed")?;
        if release.schema != 1
            || !sequence(&release.version)
            || release.url != format!("{base}/{}/bundle.tar.gz", release.version)
            || release.sha.len() != 40
            || release.sha256.len() != 64
            || !release
                .sha
                .bytes()
                .chain(release.sha256.bytes())
                .all(|c| c.is_ascii_hexdigit())
            || release.size == 0
            || release.size > 512 * 1024 * 1024
            || [
                release.min_shell_version.as_str(),
                release.created_at.as_str(),
            ]
            .iter()
            .any(|s| s.is_empty() || s.contains(['\r', '\n']))
        {
            return Err("invalid signed web release or channel".into());
        }
        semver::Version::parse(&release.min_shell_version).map_err(|e| e.to_string())?;
        Ok(())
    }

    fn highest(&self, store: &BundleStore) -> Result<Option<Manifest>, String> {
        let bytes = match fs::read(store.root.join(self.receipt())) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        let manifest = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        self.validate(&manifest)?;
        Ok(Some(manifest))
    }

    fn check_floor(&self, store: &BundleStore, release: &Manifest) -> Result<(), String> {
        for version in [
            Some(self.embedded.to_owned()),
            store.current_version(),
            store.staged_version(),
        ]
        .into_iter()
        .flatten()
        {
            if sequence(&version) && release.version < version {
                return Err("release predates installed or waiting code".into());
            }
        }
        Ok(())
    }

    // Called under the shell's single update lock before starting a download.
    pub(crate) fn observe(&self, store: &BundleStore, release: &Manifest) -> Result<(), String> {
        self.validate(release)?;
        self.check_floor(store, release)?;
        if let Some(high) = self.highest(store)? {
            match release.version.cmp(&high.version) {
                std::cmp::Ordering::Less => return Err("stale desktop release".into()),
                std::cmp::Ordering::Equal if release != &high => {
                    return Err("conflicting desktop release".into())
                }
                std::cmp::Ordering::Equal => return Ok(()),
                _ => {}
            }
        }
        store.write_atomic(
            &self.receipt(),
            &serde_json::to_vec(release).map_err(|e| e.to_string())?,
        )
    }

    pub(crate) fn still_latest(
        &self,
        store: &BundleStore,
        release: &Manifest,
    ) -> Result<(), String> {
        self.check_floor(store, release)?;
        if self.highest(store)?.as_ref() != Some(release) {
            return Err("superseded desktop download".into());
        }
        Ok(())
    }

    /// Choose the embedded app on the first native upgrade from an old
    /// client. Never treat a damaged sealed installation as a legacy one.
    pub(crate) fn select_installed(&self, store: &mut BundleStore, shell: &str) -> Result<(), String> {
        store.cache_only = self.verify_installed(store, shell)?;
        Ok(())
    }

    /// A newer feed receipt may belong to the next update. Check an already
    /// selected installation against its own release, without network access.
    pub(crate) fn verify_installed(&self, store: &BundleStore, shell: &str) -> Result<Option<String>, String> {
        let Some(version) = store.checked_pointer(super::CURRENT)? else { return Ok(None) };
        if !store.is_usable(&version) {
            return Err("selected desktop bundle is unavailable".into());
        }
        let dir = store.version_dir(&version);
        if !dir.join(CHECKSUM).try_exists().map_err(|e| e.to_string())?
            && !dir.join(".archive-sha256").try_exists().map_err(|e| e.to_string())?
        {
            let bytes = fs::read(dir.join(super::BUNDLE_META)).map_err(|e| e.to_string())?;
            let meta: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
            if meta.get("receipt_format").is_some()
                || store.info(&version).is_none_or(|info| info.version != version) {
                return Err("missing desktop release receipts".into());
            }
            // No signed receipt on disk. Return the revision to exclude from
            // execution even if it claims support in shell-features.json.
            return Ok(Some(version));
        }
        let (release, digest) = read_seal(&dir)?;
        self.validate(&release)?;
        if release.version != version || store.info(&version)
            .is_none_or(|info| info.version != version || info.sha != release.sha) {
            return Err("installed desktop identity changed".into());
        }
        crate::hot_bundle::manifest::shell_meets_floor(shell, &release.min_shell_version)?;
        check_files(&dir, &release, &digest)?;
        Ok(None)
    }

    /// Check every file again at launch, including chunks that the initial page never requests.
    pub(crate) fn verify_waiting(&self, store: &BundleStore, shell: &str) -> Result<(), String> {
        let release = self.check_waiting_identity(store, shell)?;
        verify_tree(&store.version_dir(&release.version), &release)
    }

    pub(crate) fn verify_paused(&self, store: &BundleStore, version: &str, shell: &str) -> Result<(), String> {
        let release = self.highest(store)?.ok_or("missing signed release for paused launch")?;
        self.check_floor(store, &release)?;
        if release.version != version || store.info(version)
            .is_none_or(|info| info.version != version || info.sha != release.sha) {
            return Err("paused launch identity changed".into());
        }
        crate::hot_bundle::manifest::shell_meets_floor(shell, &release.min_shell_version)?;
        verify_tree(&store.version_dir(version), &release)
    }

    pub(crate) fn check_waiting_identity(&self, store: &BundleStore, shell: &str) -> Result<Manifest,String> {
        let version = store.staged_version().ok_or("missing waiting version")?;
        if !sequence(&version) {
            return Err("invalid waiting version".into());
        }
        let release = self.highest(store)?.ok_or("no signed release receipt")?;
        self.check_floor(store, &release)?;
        if release.version != version
            || store
                .info(&version)
                .is_none_or(|i| i.version != version || i.sha != release.sha)
        {
            return Err("waiting bundle does not match release".into());
        }
        crate::hot_bundle::manifest::shell_meets_floor(shell, &release.min_shell_version)?;
        Ok(release)
    }
}

impl BundleStore {
    pub(crate) fn forget_waiting(&self) -> Result<(), String> {
        self.clear_pointer(STAGED)
    }
}

// A local checksum detects storage loss between verified archive extraction
// and activation. It is never an authorization to download or execute code.
const CHECKSUM: &str = ".tree-sha256";
fn tree(dir: &Path, release: &Manifest) -> Result<String, String> {
    fn visit(root: &Path, dir: &Path, files: &mut Vec<String>) -> Result<(), String> {
        if !dir.symlink_metadata().map_err(|e| e.to_string())?.is_dir() {
            return Err("invalid bundle directory".into());
        }
        for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
            let path = entry.map_err(|e| e.to_string())?.path();
            let kind = path
                .symlink_metadata()
                .map_err(|e| e.to_string())?
                .file_type();
            if kind.is_dir() {
                visit(root, &path, files)?;
                continue;
            }
            if !kind.is_file() {
                return Err("unexpected bundle link".into());
            }
            let name = path
                .strip_prefix(root)
                .map_err(|e| e.to_string())?
                .to_str()
                .ok_or("invalid filename")?
                .replace(std::path::MAIN_SEPARATOR, "/");
            if matches!(
                name.as_str(),
                CHECKSUM | super::BUNDLE_META | ".archive-sha256"
            ) {
                continue;
            }
            if name.contains(['\n', '\r']) || files.len() >= 8192 {
                return Err("invalid tree".into());
            }
            files.push(format!(
                "{}  {}\n",
                archive::sha256_hex_of_file(&path)?,
                name
            ));
        }
        Ok(())
    }
    let mut files = Vec::new();
    visit(dir, dir, &mut files)?;
    files.sort_unstable();
    let mut hash = Sha256::new();
    hash.update(release.signature.as_bytes());
    for file in files {
        hash.update(file.as_bytes())
    }
    Ok(hex::encode(hash.finalize()))
}

pub(crate) fn seal_tree(dir: &Path, release: &Manifest) -> Result<(), String> {
    use std::io::Write;
    let digest = tree(dir, release)?;
    // The boot challenge reads this receipt. Bind it to the same signed
    // archive as the rest of the tree, even for reconstructed releases.
    let mut receipt = fs::File::create_new(dir.join(".archive-sha256")).map_err(|e| e.to_string())?;
    receipt.write_all(release.sha256.to_ascii_lowercase().as_bytes())
        .and_then(|_| receipt.sync_all())
        .map_err(|e| e.to_string())?;
    let mut file = fs::File::create_new(dir.join(CHECKSUM)).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec(&(release, digest)).map_err(|e| e.to_string())?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())
}

pub(crate) fn verify_tree(dir: &Path, release: &Manifest) -> Result<(), String> {
    let (saved, digest) = read_seal(dir)?;
    if saved != *release {
        return Err("desktop tree release mismatch".into());
    }
    check_files(dir, release, &digest)
}

fn read_seal(dir: &Path) -> Result<(Manifest, String), String> {
    let bytes = fs::read(dir.join(CHECKSUM)).map_err(|e| e.to_string())?;
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

fn check_files(dir: &Path, release: &Manifest, digest: &str) -> Result<(), String> {
    let actual = tree(dir, release)?;
    let receipt = fs::read_to_string(dir.join(".archive-sha256")).map_err(|e| e.to_string())?;
    if receipt != release.sha256.to_ascii_lowercase() {
        return Err("desktop archive receipt mismatch".into());
    }
    if digest != actual {
        return Err("incomplete or changed desktop tree".into());
    }
    Ok(())
}

// The startup selector is the only caller. It holds the single-instance
// profile before any application files have been served.
fn directory(path: &Path) -> Result<bool, String> {
    match path.symlink_metadata() {
        Ok(meta) if meta.is_dir() => Ok(true),
        Ok(_) => Err("unexpected repair directory type".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}

fn sync_parent(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    fs::File::open(path).and_then(|file| file.sync_all()).map_err(|e| e.to_string())?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

impl Feed<'_> {
    // No activation, downgrade or version switch. The exact same signed
    // release must already be installed. A newer high-water mark is never reset.
    pub(crate) fn repair_target(&self, store: &BundleStore, shell: &str) -> Result<Manifest, String> {
        let version = store.current_version().ok_or("no installed release")?;
        if !sequence(&version) || store.is_quarantined(&version) {
            return Err("ineligible desktop release".into());
        }
        for name in [super::PENDING, "activation.json"] {
            if store.root.join(name).try_exists().map_err(|e| e.to_string())? {
                return Err("incomplete activation".into());
            }
        }
        let dir = store.version_dir(&version);
        if !directory(&dir)? { return Err("missing installed directory".into()); }
        let info = store.info(&version).ok_or("missing installation metadata")?;
        let latest = self.highest(store)?;
        let release = match read_seal(&dir) {
            Ok((release,_)) => release,
            Err(_) => latest.clone().ok_or("no signed repair identity")?,
        };
        self.validate(&release)?;
        crate::hot_bundle::manifest::shell_meets_floor(shell, &release.min_shell_version)?;
        if release.version != version || info.version != version || info.sha != release.sha ||
            latest.as_ref().is_some_and(|m| m.version == version && m != &release) {
            return Err("ambiguous desktop repair identity".into());
        }
        Ok(release)
    }

    // The only gap in the exchange is between the two same-volume renames.
    // Restore the old bytes in that gap. Verification still gates all use.
    pub(crate) fn resume_exchange(&self, store: &BundleStore) -> Result<(), String> {
        let Some(version) = store.current_version().filter(|v| sequence(v)) else { return Ok(()) };
        let old = store.root.join(format!(".repair-old-{version}"));
        if !directory(&old)? { return Ok(()) }
        let target = store.version_dir(&version);
        if directory(&target)? { return Ok(()) }
        let bytes = fs::read(old.join(super::BUNDLE_META)).map_err(|e| e.to_string())?;
        let info: super::BundleInfo = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        let release = read_seal(&old).map(|v| v.0).or_else(|_| self.highest(store)?.ok_or_else(|| "no interrupted repair receipt".to_owned()))?;
        self.validate(&release)?;
        if info.version != version || release.version != version || info.sha != release.sha {
            return Err("unknown interrupted repair".into());
        }
        fs::rename(old, target).map_err(|e| e.to_string())?;
        sync_parent(&store.root)
    }

    pub(crate) fn finish_repair(&self, store: &BundleStore, shell: &str, release: &Manifest, fresh: &Path) -> Result<(), String> {
        if self.repair_target(store, shell)? != *release || !directory(fresh)? || !fresh.join("index.html").is_file() {
            return Err("repair target changed".into());
        }
        verify_tree(fresh, release)?;
        let info = super::BundleInfo {version:release.version.clone(), sha:release.sha.clone()};
        use std::io::Write;
        let mut file = fs::File::create_new(fresh.join(super::BUNDLE_META)).map_err(|e| e.to_string())?;
        file.write_all(&installed_metadata(&info)?).and_then(|_| file.sync_all()).map_err(|e| e.to_string())?;
        drop(file);
        sync_parent(fresh)?;
        let target = store.version_dir(&release.version);
        let old = store.root.join(format!(".repair-old-{}",release.version));
        if directory(&old)? { return Err("previous repair needs inspection".into()); }
        fs::rename(&target, &old).map_err(|e| e.to_string())?;
        sync_parent(&store.root)?;
        fs::rename(fresh, &target).map_err(|e| e.to_string())?;
        sync_parent(&store.root)?;
        if self.verify_installed(store, shell)?.is_some() {
            return Err("repaired release lacks verification".into());
        }
        // Only the directory moved by this call is eligible for deletion.
        if let Err(e) = fs::remove_dir_all(old) {
            log::warn!("[hot_bundle] previous repair files retained: {e}");
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::hot_bundle::{
        manifest::tests::{pubkey_hex, signed_manifest, test_key},
        store::BundleInfo,
    };
    use base64::Engine;
    use ed25519_dalek::Signer;

    fn sign(mut release: Manifest) -> Manifest {
        let signature = test_key().sign(release.signing_string().as_bytes());
        release.signature = base64::engine::general_purpose::STANDARD.encode(signature.to_bytes());
        release
    }

    fn fixture(version: &str) -> Manifest {
        let mut release = signed_manifest(&test_key());
        release.sha = "ab".repeat(20);
        release.version = version.into();
        release.url = format!("https://example.test/production/{version}/bundle.tar.gz");
        sign(release)
    }
    fn feed(key: &str) -> Feed<'_> {
        Feed {
            url: "https://example.test/production/latest.json",
            key,
            embedded: "v0.2.5",
        }
    }

    #[test]
    fn reject_replays_even_after_restart_or_late_download() {
        let root = tempfile::tempdir().unwrap();
        let key = pubkey_hex(&test_key());
        let feed = feed(&key);
        let a = fixture("2026.12.18.07");
        let b = fixture("2026.12.18.08");
        let store = BundleStore::new(root.path().into());
        feed.observe(&store, &a).unwrap();
        feed.observe(&store, &b).unwrap();
        let reopened = BundleStore::new(root.path().into());
        assert!(feed.observe(&reopened, &a).is_err());
        assert!(feed.still_latest(&reopened, &a).is_err());
        let mut conflict = b.clone();
        conflict.sha256 = "aa".repeat(32);
        assert!(feed.observe(&reopened, &sign(conflict)).is_err());
        feed.observe(&reopened, &b).unwrap();
        fs::write(root.path().join(feed.receipt()), "corrupt").unwrap();
        assert!(feed.observe(&reopened, &a).is_err());
    }
    #[test]
    fn reject_wrong_channel_signature_date_and_local_regression() {
        let root = tempfile::tempdir().unwrap();
        let key = pubkey_hex(&test_key());
        let feed = feed(&key);
        let store = BundleStore::new(root.path().into());
        let a = fixture("2026.12.18.07");
        let mut wrong = a.clone();
        wrong.url = wrong.url.replace("/production/", "/development/");
        assert!(feed.observe(&store, &sign(wrong)).is_err());
        let mut tampered = a.clone();
        tampered.size += 1;
        assert!(feed.observe(&store, &tampered).is_err());
        for bad in [
            "..",
            "2026.02.29.01",
            "2026.09.31.01",
            "2026.12.18.9",
            "2026.12.18.07/..",
        ] {
            assert!(feed.observe(&store, &fixture(bad)).is_err());
        }
        assert!(sequence("2028.02.29.01"));
        store
            .write_pointer(super::super::CURRENT, "2026.12.18.08")
            .unwrap();
        assert!(feed.observe(&store, &a).is_err());
        assert!(!root.path().join(feed.receipt()).exists());
    }

    #[test]
    fn same_release_repair_survives_a_cut_between_renames_and_preserves_other_versions() {
        let root = tempfile::tempdir().unwrap();
        let key = pubkey_hex(&test_key());
        let feed = feed(&key);
        let store = BundleStore::new(root.path().into());
        let b = fixture("2026.12.18.08");
        let c = fixture("2026.12.18.09");
        let dir = store.version_dir(&b.version);
        let info = BundleInfo { version:b.version.clone(), sha:b.sha.clone() };
        let make = |dir:&Path| {
            fs::create_dir(dir).unwrap();
            fs::write(dir.join("index.html"), "entry").unwrap();
            fs::write(dir.join("lazy.js"), "module").unwrap();
            seal_tree(dir,&b).unwrap();
        };
        make(&dir);
        fs::write(dir.join(super::super::BUNDLE_META),installed_metadata(&info).unwrap()).unwrap();
        store.write_pointer(super::super::CURRENT,&b.version).unwrap();
        feed.observe(&store,&b).unwrap();
        fs::remove_file(dir.join("index.html")).unwrap();
        let target = || feed.repair_target(&store,"0.2.5");
        assert_eq!(target().unwrap(),b);
        assert!(feed.repair_target(&store,"0.1.0").is_err());
        fs::write(root.path().join("activation.json"),"pending").unwrap();
        assert!(target().is_err());
        fs::remove_file(root.path().join("activation.json")).unwrap();
        feed.observe(&store,&c).unwrap();
        assert_eq!(target().unwrap(),b);
        let scratch=root.path().join("scratch");
        make(&scratch);
        assert!(feed.finish_repair(&store,"0.2.5",&c,&scratch).is_err());
        fs::write(scratch.join("lazy.js"), "tampered").unwrap();
        assert!(feed.finish_repair(&store,"0.2.5",&b,&scratch).is_err());
        fs::write(scratch.join("lazy.js"), "module").unwrap();
        let old=root.path().join(format!(".repair-old-{}",b.version));
        fs::rename(&dir,&old).unwrap();
        feed.resume_exchange(&store).unwrap();
        assert!(dir.is_dir() && !old.exists());
        assert!(feed.verify_installed(&store,"0.2.5").is_err());
        feed.finish_repair(&store,"0.2.5",&b,&scratch).unwrap();
        feed.verify_installed(&store,"0.2.5").unwrap();
        assert_eq!(feed.highest(&store).unwrap(),Some(c));
        assert_eq!(store.current_version(),Some(b.version));
        assert!(!old.exists());
    }
    #[test]
    fn legacy_web_code_is_cache_only_across_reopens_and_never_confirms_a_trial() {
        let root = tempfile::tempdir().unwrap();
        let key = pubkey_hex(&test_key());
        let feed = feed(&key);
        let mut store = BundleStore::new(root.path().into());
        let b = fixture("2026.12.18.08");
        let dir = store.version_dir(&b.version);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("index.html"), "old page").unwrap();
        fs::write(dir.join("shell-features.json"), r#"["verified-boot-v1"]"#).unwrap();
        let info = BundleInfo { sha: b.sha.clone(), version: b.version.clone() };
        fs::write(dir.join(super::super::BUNDLE_META), serde_json::to_vec(&info).unwrap()).unwrap();
        store.write_pointer(super::super::CURRENT, &b.version).unwrap();
        for _ in 0..2 {
            store = BundleStore::new(root.path().into());
            store.launch_approved().unwrap();
            feed.select_installed(&mut store, "0.2.5").unwrap();
            assert_eq!(store.current_dir().unwrap(), None);
            assert_eq!(store.served_version().unwrap(), None);
            assert_eq!(store.current_version().as_ref(), Some(&b.version));
            assert!(feed.observe(&store, &fixture("2026.12.18.07")).is_err());
            assert_eq!(fs::read(dir.join("index.html")).unwrap(), b"old page");
        }
        let next = fixture("2026.12.18.09");
        feed.observe(&store, &next).unwrap();
        let staged = store.staging_dir();
        fs::create_dir_all(&staged).unwrap();
        fs::write(staged.join("index.html"), "new page").unwrap();
        seal_tree(&staged, &next).unwrap();
        let info = BundleInfo { sha: next.sha.clone(), version: next.version.clone() };
        store.stage(&info, &staged).unwrap();
        feed.verify_waiting(&store, "0.2.5").unwrap();
        store.approve(&next.version).unwrap();
        assert_eq!(store.launch_approved().unwrap().applied.as_ref(), Some(&next.version));
        assert_eq!(store.current_dir().unwrap(), Some(store.version_dir(&next.version)));

        // A crash before the new page confirms startup must return to the
        // embedded app even though recovery restores the old cache pointer.
        let mut reopened = BundleStore::new(root.path().into());
        assert_eq!(reopened.launch_approved().unwrap().rolled_back.as_ref(), Some(&next.version));
        feed.select_installed(&mut reopened, "0.2.5").unwrap();
        assert_eq!(reopened.current_dir().unwrap(), None);
        assert!(reopened.is_quarantined(&next.version));
        reopened.booted().unwrap();
        assert_eq!(reopened.current_version().as_ref(), Some(&b.version));
        assert_eq!(fs::read(dir.join("index.html")).unwrap(), b"old page");
        assert!(feed.observe(&reopened, &b).is_err());
    }

    #[test]
    fn installed_tree_uses_its_own_receipt_even_after_feed_advances() {
        let root = tempfile::tempdir().unwrap();
        let key = pubkey_hex(&test_key());
        let feed = feed(&key);
        let store = BundleStore::new(root.path().into());
        let b = fixture("2026.12.18.08");
        let dir = store.version_dir(&b.version);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("index.html"), "entry").unwrap();
        let font = dir.join("font.woff2");
        fs::write(&font, "font").unwrap();
        let info = BundleInfo { sha: b.sha.clone(), version: b.version.clone() };
        fs::write(dir.join(super::super::BUNDLE_META), serde_json::to_vec(&info).unwrap()).unwrap();
        store.write_pointer(super::super::CURRENT, &b.version).unwrap();
        let check = || feed.verify_installed(&store, "0.2.5");
        assert_eq!(check().unwrap().as_ref(), Some(&b.version)); // legacy installation
        fs::write(dir.join(super::super::BUNDLE_META), installed_metadata(&info).unwrap()).unwrap();
        assert!(check().is_err());
        seal_tree(&dir, &b).unwrap();
        feed.observe(&store, &fixture("2026.12.18.09")).unwrap();
        check().unwrap();
        assert!(feed.verify_installed(&store, "0.1.0").is_err());
        fs::remove_file(&font).unwrap();
        assert!(check().is_err());
        fs::write(&font, "font").unwrap();
        check().unwrap();
        let seal = dir.join(CHECKSUM);
        let bytes = fs::read(&seal).unwrap();
        let mut wrong = b.clone();
        wrong.size += 1;
        let forged = serde_json::to_vec(&(&wrong, tree(&dir, &wrong).unwrap())).unwrap();
        fs::write(&seal, forged).unwrap();
        assert!(check().is_err());
        fs::remove_file(&seal).unwrap();
        assert!(check().is_err());
        fs::write(&seal, bytes).unwrap();
        fs::remove_file(dir.join(".archive-sha256")).unwrap();
        assert!(check().is_err());
    }

    #[test]
    fn require_complete_waiting_tree_then_allow_same_release_repair() {
        let root = tempfile::tempdir().unwrap();
        let key = pubkey_hex(&test_key());
        let feed = feed(&key);
        let store = BundleStore::new(root.path().into());
        let b = fixture("2026.12.18.08");
        let stage = || {
            feed.observe(&store, &b).unwrap();
            let dir = store.staging_dir();
            fs::create_dir_all(dir.join("assets")).unwrap();
            fs::write(dir.join("index.html"), "entry").unwrap();
            fs::write(dir.join("assets/lazy.js"), "original").unwrap();
            seal_tree(&dir, &b).unwrap();
            store
                .stage(
                    &BundleInfo {
                        sha: b.sha.clone(),
                        version: b.version.clone(),
                    },
                    &dir,
                )
                .unwrap();
        };
        let check = || feed.verify_waiting(&store, "0.2.5");
        stage();
        check().unwrap();
        assert!(feed.verify_waiting(&store, "0.1.0").is_err());
        let dir = store.version_dir(&b.version);
        feed.verify_paused(&store, &b.version, "0.2.5").unwrap();
        assert!(feed.verify_paused(&store, &b.version, "0.1.0").is_err());
        let receipt = dir.join(".archive-sha256");
        fs::write(&receipt, "ff".repeat(32)).unwrap();
        assert!(check().is_err());
        assert!(feed.verify_paused(&store, &b.version, "0.2.5").is_err());
        fs::remove_file(&receipt).unwrap();
        assert!(check().is_err());
        fs::write(&receipt, b.sha256.to_ascii_lowercase()).unwrap();
        check().unwrap();
        let lazy = dir.join("assets/lazy.js");
        fs::write(&lazy, "modified").unwrap();
        assert!(check().is_err());
        fs::remove_file(&lazy).unwrap();
        assert!(check().is_err());
        fs::remove_dir_all(&dir).unwrap();
        assert!(check().is_err());
        store.forget_waiting().unwrap();
        stage();
        check().unwrap();
        feed.observe(&store, &fixture("2026.12.18.09")).unwrap();
        assert!(check().is_err());
    }
}
