//! The signed offline inventory determines what may be reused. Embedded
//! assets can be transformed during packaging (especially CSP in HTML).
//! Verify actual resolved bytes, including after installing a newer shell.
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use tauri::AppHandle;

pub(super) struct Installed<'a> {
    read: Box<dyn Fn(&str) -> Option<Vec<u8>> + Send + Sync + 'a>,
    by_hash: HashMap<String, String>,
}

impl<'a> Installed<'a> {
    pub(super) fn from_app(app: &'a AppHandle, needed: &std::collections::HashSet<&str>) -> Self {
        let resolver = app.asset_resolver();
        // iter() exposes the compressed representation. Resolve by the exact
        // embedded path for the same bytes the installed shell would serve.
        let paths = resolver.iter().map(|(path, _)| path.into_owned());
        Self::index(paths, needed, |path| {
            app.asset_resolver().get(path.to_owned()).map(|a| a.bytes)
        })
    }

    pub(super) fn index(
        paths: impl Iterator<Item = String>,
        needed: &std::collections::HashSet<&str>,
        read: impl Fn(&str) -> Option<Vec<u8>> + Send + Sync + 'a,
    ) -> Self {
        let mut by_hash = HashMap::new();
        for path in paths {
            if by_hash.len() == needed.len() {
                break;
            }
            let Some(bytes) = read(&path) else { continue };
            let hash = hex::encode(Sha256::digest(&bytes));
            if needed.contains(hash.as_str()) {
                by_hash.insert(hash, path);
            }
        }
        Self {
            read: Box::new(read),
            by_hash,
        }
    }

    pub(super) fn contains(&self, digest: &str) -> bool {
        self.by_hash.contains_key(digest)
    }

    pub(super) fn verified(&self, digest: &str, size: u64) -> Option<Vec<u8>> {
        let bytes = (self.read)(self.by_hash.get(digest)?)?;
        (bytes.len() as u64 == size && hex::encode(Sha256::digest(&bytes)) == digest)
            .then_some(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    #[test]
    fn matches_by_content_and_refuses_transformed_or_changed_bytes() {
        let changed = AtomicBool::new(false);
        let digest = hex::encode(Sha256::digest(b"module"));
        let html = hex::encode(Sha256::digest(b"html"));
        let needed = [digest.as_str(), html.as_str()].into_iter().collect();
        let assets = Installed::index(
            ["/old.js".into(), "/index.html".into()].into_iter(),
            &needed,
            |path| match path {
                "/old.js" if !changed.load(Ordering::Relaxed) => Some(b"module".to_vec()),
                "/old.js" => Some(b"broken".to_vec()),
                "/index.html" => Some(b"html with CSP".to_vec()),
                _ => None,
            },
        );
        assert!(assets.contains(&digest));
        assert!(!assets.contains(&html));
        assert!(assets.verified(&digest, 7).is_none());
        assert_eq!(assets.verified(&digest, 6).unwrap(), b"module");
        changed.store(true, Ordering::Relaxed);
        assert!(assets.verified(&digest, 6).is_none());
    }
}
