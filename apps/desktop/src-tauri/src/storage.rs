use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{fs, io::ErrorKind, path::Path};

use crate::AppResult;

pub const DEFAULT_PORT: u16 = 11471;
pub const LOCAL_ID: &str = "openmesh-local";
const VAULT_SERVICE: &str = "io.openmesh.desktop";

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Locale {
    #[default]
    En,
    Pt,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Credential {
    pub id: String,
    pub provider: String,
    pub label: String,
    pub tier: String,
    pub base_url: Option<String>,
    #[serde(rename = "secret_ref", skip_serializing_if = "Option::is_none")]
    pub secret_ref: Option<String>,
}

impl Credential {
    pub fn sanitized(&self, state: &str) -> Value {
        json!({
            "id": self.id, "provider": self.provider, "label": self.label, "tier": self.tier,
            "baseUrl": self.base_url, "state": state, "hasSecret": self.secret_ref.is_some(),
        })
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(default)]
pub struct Settings {
    pub port: u16,
    pub locale: Locale,
    pub providers: Vec<Credential>,
    pub profiles: Map<String, Value>,
    pub local_key_ref: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        let model = if cfg!(target_os = "macos") {
            "qwen3:4b"
        } else {
            "default"
        };
        Self {
            port: DEFAULT_PORT,
            locale: Locale::En,
            providers: Vec::new(),
            profiles: Map::from_iter([(
                String::from("modal-m1.0-pro"),
                json!({
                    "defaultEffort": "balanced", "mode": "auto",
                    "candidates": [{"credential": LOCAL_ID, "model": model, "enabled": true}]
                }),
            )]),
            local_key_ref: None,
        }
    }
}

pub fn load(path: &Path) -> AppResult<Settings> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "settings"),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(Settings::default()),
        Err(_) => Err("settings"),
    }
}

pub fn persist(path: &Path, settings: &Settings) -> AppResult<()> {
    let directory = path.parent().ok_or("settings")?;
    fs::create_dir_all(directory).map_err(|_| "settings")?;
    let mut file = tempfile::NamedTempFile::new_in(directory).map_err(|_| "settings")?;
    serde_json::to_writer_pretty(&mut file, settings).map_err(|_| "settings")?;
    file.as_file().sync_all().map_err(|_| "settings")?;
    file.persist(path).map(|_| ()).map_err(|_| "settings")
}

pub fn random_id(prefix: &str) -> AppResult<String> {
    use std::fmt::Write;
    let mut entropy = [0u8; 32];
    getrandom::fill(&mut entropy).map_err(|_| "vault")?;
    let mut value = String::from(prefix);
    for byte in entropy {
        write!(value, "{byte:02x}").map_err(|_| "vault")?;
    }
    Ok(value)
}

fn entry(reference: &str) -> AppResult<keyring::Entry> {
    if !reference.starts_with("openmesh-")
        || reference.len() != 73
        || !reference[9..].bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("vault");
    }
    keyring::Entry::new(VAULT_SERVICE, reference).map_err(|_| "vault")
}

pub fn store_secret(value: &str) -> AppResult<String> {
    let reference = random_id("openmesh-")?;
    entry(&reference)?
        .set_password(value)
        .map_err(|_| "vault")?;
    Ok(reference)
}

pub fn read_secret(reference: &str) -> AppResult<String> {
    entry(reference)?.get_password().map_err(|_| "vault")
}

pub fn delete_secret(reference: Option<&str>) -> AppResult<()> {
    if let Some(reference) = reference {
        match entry(reference)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => (),
            Err(_) => return Err("vault"),
        }
    }
    Ok(())
}
