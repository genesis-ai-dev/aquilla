//! A promise from a verified installer only defers transfers. It must never
//! be used as proof that those bytes are present on the installed system.
use base64::Engine;
use minisign_verify::{PublicKey, Signature};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;

const LIMIT: usize = 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Inventory {
    schema: String,
    installer: String,
    target: String,
    version: String,
    hashes: Vec<String>,
}

fn decode(text: &str) -> Option<String> {
    String::from_utf8(
        base64::engine::general_purpose::STANDARD
            .decode(text.trim())
            .ok()?,
    )
    .ok()
}

fn verify(
    raw: &[u8],
    signature: &str,
    key: &str,
    digest: &str,
    target: &str,
    version: &str,
) -> Option<HashSet<String>> {
    if raw.len() > LIMIT || signature.len() > 4096 {
        return None;
    }
    let key = PublicKey::decode(&decode(key)?).ok()?;
    let signature = Signature::decode(&decode(signature)?).ok()?;
    key.verify(raw, &signature, false).ok()?;
    let info: Inventory = serde_json::from_slice(raw).ok()?;
    if info.schema != "aquilla-installer-v1"
        || info.version != version
        || info.target != target
        || info.installer != digest
        || info.hashes.is_empty()
        || info.hashes.len() > 8192
        || !info.hashes.windows(2).all(|pair| pair[0] < pair[1])
        || !info.hashes.iter().all(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        })
    {
        return None;
    }
    Some(info.hashes.into_iter().collect())
}

async fn get(client: &reqwest::Client, url: &str, max: usize) -> Option<Vec<u8>> {
    let mut response = client.get(url).send().await.ok()?;
    if response.status() != reqwest::StatusCode::OK
        || response
            .content_length()
            .is_some_and(|len| len > max as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > max {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

pub(crate) async fn lookup(version: &str, verified_installer: &[u8]) -> Option<HashSet<String>> {
    let version = semver::Version::parse(version).ok()?.to_string();
    let digest = hex::encode(Sha256::digest(verified_installer));
    let url=format!("https://github.com/genesis-ai-dev/aquilla/releases/download/v{version}/inventory-{digest}.json");
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../../tauri.conf.json")).ok()?;
    let key = config["plugins"]["updater"]["pubkey"].as_str()?;
    let target = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "aarch64-apple-darwin",
        ("macos", "x86_64") => "x86_64-apple-darwin",
        ("windows", "x86_64") => "x86_64-pc-windows-msvc",
        ("linux", "x86_64") => "x86_64-unknown-linux-gnu",
        _ => return None,
    };
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let url = attempt.url();
            if attempt.previous().len() < 3
                && url.scheme() == "https"
                && matches!(
                    url.host_str(),
                    Some(
                        "github.com"
                            | "release-assets.githubusercontent.com"
                            | "objects.githubusercontent.com"
                    )
                )
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .ok()?;
    let raw = get(&client, &url, LIMIT).await?;
    let sig = get(&client, &format!("{url}.sig"), 4096).await?;
    verify(
        &raw,
        std::str::from_utf8(&sig).ok()?,
        key,
        &digest,
        target,
        &version,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires a disposable CLI-signed fixture"]
    fn installer_roundtrip() {
        let path = std::env::var("AQUILLA_INVENTORY_FIXTURE").unwrap();
        let raw = std::fs::read(&path).unwrap();
        let sig = std::fs::read_to_string(format!("{path}.sig")).unwrap();
        let key = std::env::var("AQUILLA_INVENTORY_PUBLIC").unwrap();
        let digest = hex::encode(Sha256::digest(b"installer"));
        let valid = verify(&raw, &sig, &key, &digest, "test", "1.0.0").unwrap();
        assert!(valid.contains(&hex::encode(Sha256::digest(b"ui"))));
        assert!(verify(&raw, &sig, &key, &digest, "test", "1.0.1").is_none());
        assert!(verify(&raw, &sig, &key, &digest, "other", "1.0.0").is_none());
        assert!(verify(&raw, &sig, &key, "wrong", "test", "1.0.0").is_none());
        assert!(verify(&raw[1..], &sig, &key, &digest, "test", "1.0.0").is_none());
    }
}
