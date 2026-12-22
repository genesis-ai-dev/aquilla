//! Offline assembly from a separately signed inventory. Keep production
//! discovery disabled until channel ordering and recovery gates are approved.
use super::embedded::Installed;
use super::manifest::Manifest;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Index {
    schema: u32,
    release: String,
    files: Vec<Asset>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Asset {
    path: String,
    sha256: String,
    size: u64,
    compressed: u64,
    object: String,
}

const REPAIR_INDEX: &str = ".repair-index-v1";

fn safe_path(path: &str) -> bool {
    path.len() <= 240
        && !path
            .split('/')
            .next()
            .unwrap_or("")
            .eq_ignore_ascii_case(REPAIR_INDEX)
        && !matches!(
            path.to_ascii_lowercase().as_str(),
            "bundle.json" | "asset-manifest.json" | ".tree-sha256" | ".archive-sha256"
        )
        && path.split('/').all(|part| {
            let base = part.split('.').next().unwrap_or("").to_ascii_uppercase();
            !part.is_empty()
                && !part.ends_with('.')
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                && !matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                && !(base.len() == 4
                    && (base.starts_with("COM") || base.starts_with("LPT"))
                    && base.as_bytes()[3].is_ascii_digit())
        })
}

fn authenticate(manifest: &Manifest, key: &str, raw: &[u8], sig: &[u8]) -> Result<Index, String> {
    if manifest.schema != 1 || raw.len() > 2 * 1024 * 1024 {
        return Err("unsupported release or index size".into());
    }
    manifest.verify_signature(key)?;
    let bytes: [u8; 32] = hex::decode(key)
        .map_err(|e| e.to_string())?
        .try_into()
        .map_err(|_| "bad key")?;
    let key = VerifyingKey::from_bytes(&bytes).map_err(|e| e.to_string())?;
    let signature = Signature::from_slice(sig).map_err(|e| e.to_string())?;
    key.verify_strict(&[b"aquilla-assets-v1\n", raw].concat(), &signature)
        .map_err(|e| e.to_string())?;
    let index: Index = serde_json::from_slice(raw).map_err(|e| e.to_string())?;
    if index.schema != 1 || index.release != manifest.signature || index.files.len() > 8191 {
        return Err("wrong release or file count".into());
    }
    let mut names = HashSet::new();
    let mut expanded = 0;
    let mut wire = 0;
    for file in &index.files {
        if !safe_path(&file.path)
            || !names.insert(file.path.to_ascii_lowercase())
            || [&file.sha256, &file.object].iter().any(|hash| {
                hash.len() != 64
                    || !hash
                        .bytes()
                        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            })
            || file.size > 32 * 1024 * 1024
            || file.compressed == 0
            || file.compressed > 33 * 1024 * 1024
        {
            return Err("invalid inventory entry".into());
        }
        expanded += file.size;
        wire += file.compressed;
    }
    if wire > 512 * 1024 * 1024
        || expanded > 512 * 1024 * 1024
        || !index
            .files
            .iter()
            .any(|f| f.path == "index.html" && f.size > 0)
    {
        return Err("invalid offline tree".into());
    }
    Ok(index)
}

// The caller owns the fresh scratch directory. Only a successful return may
// enter the ordinary stage path, after another freshness and safety check.
async fn assemble<F: std::future::Future<Output = Result<Vec<u8>, String>> + Send>(
    index: &Index,
    local: &mut HashMap<String, PathBuf>,
    scratch: &Path,
    installed: Option<&Installed<'_>>,
    mut fetch: impl FnMut(String, u64) -> F,
) -> Result<(), String> {
    fs::create_dir(scratch).map_err(|e| e.to_string())?;
    for file in &index.files {
        let valid = |data: &[u8]| {
            data.len() as u64 == file.size && hex::encode(Sha256::digest(data)) == file.sha256
        };
        let cached = local.get(&file.sha256).and_then(|path| {
            let meta = path.symlink_metadata().ok()?;
            if !meta.is_file() || meta.len() != file.size {
                return None;
            }
            let mut bytes = Vec::new();
            fs::File::open(path)
                .ok()?
                .take(file.size + 1)
                .read_to_end(&mut bytes)
                .ok()?;
            valid(&bytes).then_some(bytes)
        });
        let embedded = installed.filter(|assets| assets.contains(&file.sha256));
        let data = match cached {
            None if embedded.is_some() => embedded
                .and_then(|assets| assets.verified(&file.sha256, file.size))
                .ok_or("installed asset changed while assembling")?,
            Some(data) => data,
            None => {
                let compressed = fetch(file.object.clone(), file.compressed).await?;
                if compressed.len() as u64 != file.compressed
                    || hex::encode(Sha256::digest(&compressed)) != file.object
                {
                    return Err("incorrect transfer size or digest".into());
                }
                let mut data = Vec::new();
                flate2::read::GzDecoder::new(&compressed[..])
                    .take(file.size + 1)
                    .read_to_end(&mut data)
                    .map_err(|e| e.to_string())?;
                if !valid(&data) {
                    return Err("incorrect asset digest".into());
                }
                data
            }
        };
        let path = scratch.join(&file.path);
        fs::create_dir_all(path.parent().ok_or("bad path")?).map_err(|e| e.to_string())?;
        let mut out = fs::File::create_new(&path).map_err(|e| e.to_string())?;
        std::io::Write::write_all(&mut out, &data).map_err(|e| e.to_string())?;
        out.sync_all().map_err(|e| e.to_string())?;
        if super::archive::sha256_hex_of_file(&path)? != file.sha256 {
            return Err("failed readback".into());
        }
        local.insert(file.sha256.clone(), path);
    }
    Ok(())
}

// Derive all URLs from the configured channel. An absent inventory is a
// legacy release. A broken signature or a partial transfer is never permission
// to spend another full archive's worth of bandwidth.
async fn read(
    client: &reqwest::Client,
    url: String,
    limit: u64,
    optional: bool,
) -> Result<Option<Vec<u8>>, String> {
    let mut response = client.get(url).send().await.map_err(|e| e.to_string())?;
    if optional && response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if response.status() != reqwest::StatusCode::OK
        || response.content_length().is_some_and(|n| n > limit)
    {
        return Err("asset unavailable or oversized".into());
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if data.len() as u64 + chunk.len() as u64 > limit {
            return Err("asset exceeds signed size".into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok(Some(data))
}

fn inventory(root: &Path, local: &mut HashMap<String, PathBuf>, depth: u32, remaining: &mut usize) {
    if depth > 16 || !root.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        if *remaining == 0 {
            return;
        }
        *remaining -= 1;
        let path = entry.path();
        let Ok(meta) = path.symlink_metadata() else {
            continue;
        };
        if meta.is_dir() {
            inventory(&path, local, depth + 1, remaining);
        } else if meta.is_file() && meta.len() <= 32 * 1024 * 1024 {
            if let Ok(hash) = super::archive::sha256_hex_of_file(&path) {
                local.insert(hash, path);
            }
        }
    }
}

// Independent of the staging tree, which may be removed after cancellation.
// Store only complete compressed objects. Names, sizes and digests come from
// the current signed index, never from a bookmark or a directory listing.
fn prepare_cache(dir: &Path, files: &[Asset]) -> Result<HashSet<String>, String> {
    match fs::create_dir(dir) {
        Ok(()) => (),
        Err(err)
            if err.kind() == std::io::ErrorKind::AlreadyExists
                && dir.symlink_metadata().is_ok_and(|m| m.is_dir()) =>
        {
            ()
        }
        Err(err) => return Err(err.to_string()),
    }
    let wanted: HashMap<_, _> = files
        .iter()
        .map(|a| (a.object.as_str(), a.compressed))
        .collect();
    let mut valid = HashSet::new();
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name != "partial" && !(name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit())) {
            continue;
        }
        let meta = path.symlink_metadata().map_err(|e| e.to_string())?;
        if !meta.is_file() {
            return Err("unsafe resume entry".into());
        }
        if wanted.get(name) == Some(&meta.len())
            && super::archive::sha256_hex_of_file(&path)? == name
        {
            valid.insert(name.to_owned());
        } else {
            fs::remove_file(path).map_err(|e| e.to_string())?;
        }
    }
    Ok(valid)
}

pub(super) fn release_cache(dir: &Path) -> Result<(), String> {
    if dir.try_exists().map_err(|e| e.to_string())? {
        prepare_cache(dir, &[])?;
        fs::remove_dir(dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

async fn obtain(
    client: &reqwest::Client,
    base: &str,
    dir: &Path,
    cached: bool,
    digest: String,
    limit: u64,
) -> Result<Vec<u8>, String> {
    use std::io::Write;
    let dest = dir.join(&digest);
    if cached {
        if !dest
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() == limit)
        {
            return Err("resume object changed".into());
        }
        let mut bytes = Vec::new();
        fs::File::open(dest)
            .map_err(|e| e.to_string())?
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        return Ok(bytes); // assemble verifies both digests again.
    }
    let data = read(client, format!("{base}/objects/{digest}"), limit, false)
        .await?
        .ok_or("missing object")?;
    if data.len() as u64 != limit || hex::encode(Sha256::digest(&data)) != digest {
        return Err("incorrect object digest or size".into());
    }
    let temp = dir.join("partial");
    let mut out = fs::File::create_new(&temp).map_err(|e| e.to_string())?;
    out.write_all(&data)
        .and_then(|_| out.sync_all())
        .map_err(|e| e.to_string())?;
    drop(out);
    fs::rename(temp, dest).map_err(|e| e.to_string())?;
    Ok(data)
}

// Repair can use a previously signed inventory even after the channel advances.
// In that mode no release-specific URL is read, only immutable content objects.
pub(super) enum Inventory<'a> {
    Published(&'a str),
    Installed(&'a str),
}

fn installed_index(sources: &[PathBuf]) -> Result<Option<(Vec<u8>, Vec<u8>)>, String> {
    let path = sources
        .first()
        .ok_or("no installed source")?
        .join(REPAIR_INDEX);
    const LIMIT: u64 = 2 * 1024 * 1024 + 64;
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Ok(m) if m.is_file() && m.len() <= LIMIT => (),
        _ => return Err("unreadable local asset inventory".into()),
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let Some((sig, body)) = bytes.split_at_checked(64) else {
        return Ok(None);
    };
    Ok(Some((body.to_vec(), sig.to_vec())))
}

pub(super) async fn reconstruct(
    app: Option<&tauri::AppHandle>,
    incoming: Option<&HashSet<String>>,
    manifest: &Manifest,
    key: &str,
    origin: Inventory<'_>,
    sources: &[PathBuf],
    cache: &Path,
    scratch: &Path,
    capacity: impl Fn(u64) -> Result<(), String>,
) -> Result<bool, String> {
    manifest.verify_signature(key)?;
    let feed = match origin {
        Inventory::Published(url) | Inventory::Installed(url) => url,
    };
    let base = feed.strip_suffix("/latest.json").ok_or("invalid feed")?;
    if (!base.starts_with("https://") && !(cfg!(test) && base.starts_with("http://127.0.0.1:")))
        || manifest.schema != 1
        || manifest.url != format!("{base}/{}/bundle.tar.gz", manifest.version)
        || !manifest
            .version
            .bytes()
            .all(|b| b.is_ascii_digit() || b == b'.')
        || manifest.version.split('.').count() != 4
        || manifest.version.split('.').any(str::is_empty)
    {
        return Err("invalid incremental channel".into());
    }
    let client = reqwest::Client::builder()
        // Hashing cached files between requests can outlive a CDN keep-alive.
        .pool_idle_timeout(std::time::Duration::from_secs(2))
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let repair = matches!(origin, Inventory::Installed(_));
    let (body, sig) = if repair {
        installed_index(sources)?.ok_or("missing installed inventory")?
    } else {
        let dir = format!("{base}/{}", manifest.version);
        let Some(body) = read(&client, format!("{dir}/assets.json"), 2 * 1024 * 1024, true).await?
        else {
            return Ok(false);
        };
        let sig = read(&client, format!("{dir}/assets.sig"), 64, false)
            .await?
            .ok_or("missing signature")?;
        (body, sig)
    };
    let index = authenticate(manifest, key, &body, &sig)?;
    let verified = prepare_cache(cache, &index.files)?;
    let mut local = HashMap::new();
    for root in sources {
        inventory(root, &mut local, 0, &mut 16384);
    }
    let needed: HashSet<_> = index
        .files
        .iter()
        .filter(|file| !local.contains_key(&file.sha256) && !verified.contains(&file.object))
        .map(|file| file.sha256.as_str())
        .collect();
    let installed = app
        .filter(|_| !needed.is_empty())
        .map(|app| Installed::from_app(app, &needed));
    let mut missing = HashSet::new();
    let mut wire = if repair {
        0
    } else {
        (body.len() + sig.len()) as u64
    };
    let mut size = 0;
    for file in &index.files {
        if incoming.is_some_and(|hashes| hashes.contains(&file.sha256)) {
            continue;
        }
        if incoming.is_none() {
            size += file.size + 8192;
        }
        if !local.contains_key(&file.sha256)
            && !verified.contains(&file.object)
            && !installed
                .as_ref()
                .is_some_and(|assets| assets.contains(&file.sha256))
            && missing.insert(file.sha256.as_str())
        {
            wire += file.compressed;
            size += file.compressed + 8192;
        }
    }
    if !missing.is_empty() && wire >= manifest.size {
        if repair {
            return Err("repair would exceed the archive transfer budget".into());
        }
        return Ok(false);
    }
    capacity(size + (body.len() + sig.len()) as u64 + 8192)?;
    if incoming.is_some() {
        // Native inventory is only a download hint. Never publish a tree
        // assembled against a not-yet-installed app. A later process will
        // check its own embedded bytes and verify the complete tree.
        for file in &index.files {
            if missing.remove(file.sha256.as_str()) {
                obtain(
                    &client,
                    base,
                    cache,
                    false,
                    file.object.clone(),
                    file.compressed,
                )
                .await?;
            }
        }
        return Ok(false);
    }
    assemble(
        &index,
        &mut local,
        scratch,
        installed.as_ref(),
        |digest, limit| {
            obtain(
                &client,
                base,
                cache,
                verified.contains(&digest),
                digest,
                limit,
            )
        },
    )
    .await?;
    save_index(scratch, &sig, &body)?;
    Ok(true)
}

fn save_index(root: &Path, signature: &[u8], bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut file = fs::File::create_new(root.join(REPAIR_INDEX)).map_err(|e| e.to_string())?;
    file.write_all(signature)
        .and_then(|_| file.write_all(bytes))
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())
}

// Keep only the small signed inventory. Verify it again on each repair.
// Determine whether all content is available before writing any files.
pub(super) async fn restore_local(
    app: Option<&tauri::AppHandle>,
    release: &Manifest,
    key: &str,
    sources: &[PathBuf],
    scratch: &Path,
    capacity: impl Fn(u64) -> Result<(), String>,
) -> Result<bool, String> {
    let Some((body, sig)) = installed_index(sources)? else {
        return Ok(false);
    };
    // A damaged local copy cannot authorize any writes. Allow the caller
    // to check the signed channel for the same release. After a feed advance
    // reconstruct still requires the installed inventory to authenticate.
    let Ok(index) = authenticate(release, key, &body, &sig) else {
        return Ok(false);
    };
    let mut local = HashMap::new();
    for root in sources {
        if root.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            inventory(root, &mut local, 0, &mut 16384);
        }
    }
    let needed: HashSet<_> = index
        .files
        .iter()
        .map(|f| f.sha256.as_str())
        .filter(|hash| !local.contains_key(*hash))
        .collect();
    let installed = app
        .filter(|_| !needed.is_empty())
        .map(|app| Installed::from_app(app, &needed));
    if !needed
        .iter()
        .all(|hash| installed.as_ref().is_some_and(|a| a.contains(hash)))
    {
        return Ok(false);
    }
    let size = index.files.iter().map(|f| f.size + 8192).sum::<u64>();
    capacity(size + (body.len() + sig.len()) as u64 + 8192)?;
    assemble(
        &index,
        &mut local,
        scratch,
        installed.as_ref(),
        |_, _| async { Err("verified local asset disappeared".into()) },
    )
    .await?;
    save_index(scratch, &sig, &body)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::super::manifest::tests::{pubkey_hex, signed_manifest, test_key};
    use super::*;
    use ed25519_dalek::Signer;
    use std::io::Write;

    fn fixture(names: &[&str]) -> (Manifest, Vec<u8>, Vec<u8>, Vec<u8>) {
        let release = signed_manifest(&test_key());
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gzip.write_all(b"content").unwrap();
        let gzip = gzip.finish().unwrap();
        let files: Vec<_> = names.iter().map(|name| serde_json::json!({
            "path":name, "size":7, "object":hex::encode(Sha256::digest(&gzip)), "compressed":gzip.len(), "sha256":hex::encode(Sha256::digest(b"content"))
        })).collect();
        let body = serde_json::to_vec(
            &serde_json::json!({"schema":1,"release":release.signature,"files":files}),
        )
        .unwrap();
        let signature = test_key().sign(&[b"aquilla-assets-v1\n", body.as_slice()].concat());
        (release, body, signature.to_bytes().to_vec(), gzip)
    }

    #[tokio::test]
    async fn offline_repair_uses_only_verified_local_bytes_and_defers_without_space() {
        let (release, body, sig, _) = fixture(&["index.html", "assets/main.js"]);
        let key = pubkey_hex(&test_key());
        let work = tempfile::tempdir().unwrap();
        let source = work.path().join("damaged");
        let previous = work.path().join("previous");
        let scratch = work.path().join("replacement");
        fs::create_dir(&source).unwrap();
        fs::create_dir(&previous).unwrap();
        save_index(&source, &sig, &body).unwrap();
        let sources = [source.clone(), previous.clone()];
        let restore = |allow: bool| {
            restore_local(None, &release, &key, &sources, &scratch, move |_| {
                if allow {
                    Ok(())
                } else {
                    Err("space".into())
                }
            })
        };
        assert!(!restore(true).await.unwrap());
        assert!(!scratch.exists());
        fs::write(previous.join("other-name.js"), "content").unwrap();
        assert!(restore(false).await.is_err());
        assert!(!scratch.exists());
        let mut tampered = [sig.clone(), body.clone()].concat();
        tampered[0] ^= 1;
        for damaged in [vec![0; 32], vec![0; 64], tampered] {
            fs::write(source.join(REPAIR_INDEX), &damaged).unwrap();
            assert!(!restore(true).await.unwrap());
            assert!(!scratch.exists());
            assert_eq!(fs::read(source.join(REPAIR_INDEX)).unwrap(), damaged);
        }
        fs::remove_file(source.join(REPAIR_INDEX)).unwrap();
        save_index(&source, &sig, &body).unwrap();
        assert!(restore(true).await.unwrap());
        assert_eq!(
            fs::read(scratch.join("assets/main.js")).unwrap(),
            b"content"
        );
        assert_eq!(
            fs::read(scratch.join(REPAIR_INDEX)).unwrap(),
            fs::read(source.join(REPAIR_INDEX)).unwrap()
        );
        assert!(!source.join("index.html").exists());
    }

    #[test]
    fn resume_prunes_partial_corrupt_and_obsolete_objects_without_touching_other_files() {
        let (release, body, sig, compressed) = fixture(&["index.html"]);
        let index = authenticate(&release, &pubkey_hex(&test_key()), &body, &sig).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let id = &index.files[0].object;
        fs::write(path.join(id), &compressed).unwrap();
        fs::write(path.join("partial"), b"ab").unwrap();
        fs::write(path.join("0".repeat(64)), b"unused").unwrap();
        fs::write(path.join("unrelated"), b"keep").unwrap();
        assert!(prepare_cache(path, &index.files).unwrap().contains(id));
        assert!(!path.join("partial").exists());
        assert!(!path.join("0".repeat(64)).exists());
        fs::write(path.join(id), vec![0; compressed.len()]).unwrap();
        assert!(prepare_cache(path, &index.files).unwrap().is_empty());
        assert!(!path.join(id).exists());
        assert_eq!(fs::read(path.join("unrelated")).unwrap(), b"keep");
    }

    #[cfg(unix)]
    #[test]
    fn resume_rejects_directory_links() {
        let (release, body, sig, _) = fixture(&["index.html"]);
        let index = authenticate(&release, &pubkey_hex(&test_key()), &body, &sig).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("cache");
        std::os::unix::fs::symlink(dir.path(), &link).unwrap();
        assert!(prepare_cache(&link, &index.files).is_err());
    }

    #[test]
    fn rejects_unsafe_or_ambiguous_signed_paths() {
        for name in [
            "../x",
            "/a",
            "C:/x",
            "a\\b",
            "a/./b",
            "assets/CON.js",
            "INDEX.HTML",
            "bundle.json",
            "x.",
            "a//b",
        ] {
            let (release, body, sig, _) = fixture(&["index.html", name]);
            assert!(
                authenticate(&release, &pubkey_hex(&test_key()), &body, &sig).is_err(),
                "{name}"
            );
        }
    }

    #[test]
    fn rejects_mismatched_release_and_modified_index() {
        let (mut release, mut body, sig, _) = fixture(&["index.html"]);
        let key = pubkey_hex(&test_key());
        body.push(b' ');
        assert!(authenticate(&release, &key, &body, &sig).is_err());
        body.pop();
        release.version.push('1');
        use base64::Engine;
        release.signature = base64::engine::general_purpose::STANDARD.encode(
            test_key()
                .sign(release.signing_string().as_bytes())
                .to_bytes(),
        );
        assert!(authenticate(&release, &key, &body, &sig).is_err());
    }

    #[tokio::test]
    async fn installed_source_avoids_fetch_even_without_a_downloaded_web_tree() {
        let (release, body, sig, _) = fixture(&["index.html", "assets/renamed.js"]);
        let index = authenticate(&release, &pubkey_hex(&test_key()), &body, &sig).unwrap();
        let needed = [index.files[0].sha256.as_str()].into_iter().collect();
        let embedded = Installed::index(["/assets/old.js".into()].into_iter(), &needed, |_| {
            Some(b"content".to_vec())
        });
        let work = tempfile::tempdir().unwrap();
        let root = work.path().join("tree");
        assemble(
            &index,
            &mut HashMap::new(),
            &root,
            Some(&embedded),
            |_, _| async { panic!("unexpected download") },
        )
        .await
        .unwrap();
        assert_eq!(
            fs::read(root.join("assets/renamed.js")).unwrap(),
            b"content"
        );
    }

    #[tokio::test]
    async fn repairs_bad_cache_once_and_reuses_verified_bytes_after_interruption() {
        let (release, body, sig, gzip) = fixture(&["index.html", "assets/copy.js"]);
        let index = authenticate(&release, &pubkey_hex(&test_key()), &body, &sig).unwrap();
        let work = tempfile::tempdir().unwrap();
        let file = work.path().join("old");
        fs::write(&file, b"damaged").unwrap();
        let mut cache = HashMap::from([(index.files[0].sha256.clone(), file.clone())]);
        for (n, bytes) in [vec![], vec![0; gzip.len()]].into_iter().enumerate() {
            assert!(assemble(
                &index,
                &mut cache,
                &work.path().join(n.to_string()),
                None,
                |_, _| std::future::ready(Ok(bytes.clone()))
            )
            .await
            .is_err());
        }
        let mut calls = 0;
        assemble(
            &index,
            &mut cache,
            &work.path().join("new"),
            None,
            |_, _| {
                calls += 1;
                std::future::ready(Ok(gzip.clone()))
            },
        )
        .await
        .unwrap();
        assert_eq!(calls, 1);
        assert_eq!(fs::read(file).unwrap(), b"damaged");
        let retry = work.path().join("retry");
        assemble(&index, &mut cache, &retry, None, |_, _| async {
            panic!("unexpected download")
        })
        .await
        .unwrap();
        assert_eq!(fs::read(retry.join("assets/copy.js")).unwrap(), b"content");
        assert!(assemble(&index, &mut cache, &retry, None, |_, _| async {
            unreachable!()
        })
        .await
        .is_err());
    }

    #[tokio::test]
    #[ignore = "run with scripts/rehearse-desktop-index.ts against a local production build"]
    async fn signed_http_roundtrip() {
        crate::install_default_tls_provider();
        let feed = std::env::var("AQUILLA_TEST_LOCAL_FEED").unwrap();
        assert!(feed.starts_with("http://127.0.0.1:"));
        let key = std::env::var("AQUILLA_TEST_KEY").unwrap();
        let source = PathBuf::from(std::env::var("AQUILLA_TEST_TREE").unwrap());
        let manifest = super::super::fetch::fetch_manifest(&feed).await.unwrap();
        let work = tempfile::tempdir().unwrap();
        let scratch = work.path().join("new");
        let sources = vec![source];
        let cache = work.path().join("cache");
        let enough_space = |_: u64| Ok(());
        assert_eq!(
            reconstruct(
                None,
                None,
                &manifest,
                &key,
                Inventory::Published(&feed),
                &sources,
                &cache,
                &scratch,
                enough_space
            )
            .await
            .unwrap_err(),
            "incorrect object digest or size"
        );
        assert_eq!(fs::read_dir(&cache).unwrap().count(), 1);
        fs::remove_dir_all(&scratch).unwrap();
        let manifest = super::super::fetch::fetch_manifest(&feed).await.unwrap();
        assert_eq!(manifest.version, "2026.12.18.02");
        // The incoming native package promises index.html. Preload the rest
        // but never stage a tree from a promise. Deliberately simulate a
        // missing installed file to prove the next verification repairs it.
        let planned = read(
            &reqwest::Client::new(),
            format!(
                "{}/2026.12.18.02/assets.json",
                feed.strip_suffix("/latest.json").unwrap()
            ),
            2 * 1024 * 1024,
            false,
        )
        .await
        .unwrap()
        .unwrap();
        let parsed: Index = serde_json::from_slice(&planned).unwrap();
        let promises = HashSet::from([parsed
            .files
            .iter()
            .find(|f| f.path == "index.html")
            .unwrap()
            .sha256
            .clone()]);
        assert!(!reconstruct(
            None,
            Some(&promises),
            &manifest,
            &key,
            Inventory::Published(&feed),
            &sources,
            &cache,
            &scratch,
            enough_space
        )
        .await
        .unwrap());
        assert!(!scratch.exists());
        assert_eq!(fs::read_dir(&cache).unwrap().count(), 2);
        assert!(reconstruct(
            None,
            None,
            &manifest,
            &key,
            Inventory::Published(&feed),
            &sources,
            &cache,
            &scratch,
            enough_space
        )
        .await
        .unwrap());
        assert_eq!(
            fs::read(scratch.join("01-latest.txt")).unwrap(),
            b"latest only"
        );
        assert!(!sources[0].join("00-first.txt").exists());
        assert!(!sources[0].join("index.html").exists());
        release_cache(&cache).unwrap();
        assert!(!cache.exists());
        // Rehearse a later offline launch without a resume cache. First
        // prove we wait when there is no exact source. Then provide the
        // same bytes under another name in a separate prior installation.
        let previous = work.path().join("previous");
        fs::create_dir(&previous).unwrap();
        let damaged = scratch.join("01-latest.txt");
        fs::remove_file(&damaged).unwrap();
        let repair = work.path().join("repair");
        let repair_sources = [scratch.clone(), previous.clone()];
        let restore = || {
            restore_local(
                None,
                &manifest,
                &key,
                &repair_sources,
                &repair,
                enough_space,
            )
        };
        assert!(!restore().await.unwrap());
        assert!(!repair.exists());
        fs::write(previous.join("renamed.txt"), b"latest only").unwrap();
        assert!(restore().await.unwrap());
        assert!(!damaged.exists());
        let bytes = fs::read(repair.join(REPAIR_INDEX)).unwrap();
        let (sig, body) = bytes.split_at(64);
        let verified = authenticate(&manifest, &key, body, sig).unwrap();
        for asset in verified.files {
            let path = repair.join(asset.path);
            assert_eq!(fs::metadata(&path).unwrap().len(), asset.size);
            assert_eq!(
                super::super::archive::sha256_hex_of_file(&path).unwrap(),
                asset.sha256
            );
        }
        // A damaged installed version has no matching local bytes. Only the
        // two missing hashes may be fetched. The fixture truncates the second.
        fs::remove_file(scratch.join("00-first.txt")).unwrap();
        let network = work.path().join("network");
        let only_installed = [scratch.clone()];
        let rebuild = || {
            reconstruct(
                None,
                None,
                &manifest,
                &key,
                Inventory::Installed(&feed),
                &only_installed,
                &cache,
                &network,
                enough_space,
            )
        };
        let receipt = scratch.join(REPAIR_INDEX);
        let signed = fs::read(&receipt).unwrap();
        let mut invalid = signed.clone();
        invalid[0] ^= 1;
        for damaged_index in [vec![0; 32], invalid] {
            fs::write(&receipt, damaged_index).unwrap();
            assert!(rebuild().await.is_err());
            assert!(!network.exists());
        }
        fs::write(&receipt, signed).unwrap();
        assert_eq!(
            rebuild().await.unwrap_err(),
            "incorrect object digest or size"
        );
        assert!(!damaged.exists());
        fs::remove_dir_all(&network).unwrap();
        assert!(rebuild().await.unwrap());
        assert_eq!(
            fs::read(network.join("00-first.txt")).unwrap(),
            b"shared verified asset"
        );
        assert_eq!(
            fs::read(network.join("01-latest.txt")).unwrap(),
            b"latest only"
        );
        assert!(!damaged.exists());
        release_cache(&cache).unwrap();
        let other = work.path().join("denied");
        assert!(reconstruct(
            None,
            None,
            &manifest,
            &key,
            Inventory::Published(&feed),
            &sources,
            &cache,
            &other,
            |_| Err("no space".into())
        )
        .await
        .is_err());
        assert!(!other.exists());
    }
}
