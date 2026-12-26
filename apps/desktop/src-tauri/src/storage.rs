use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::ErrorKind,
    path::Path,
};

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

#[derive(Clone, Deserialize, PartialEq, Serialize)]
pub struct Publication {
    #[serde(default)]
    pub all_local: bool,
    pub id: String,
    pub models: Vec<String>,
    pub secret_ref: String,
}

/// "Optimize this PC": apps are kept by the id `optimizer.rs` gives them.
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct OptimizerSettings {
    /// Close the picked apps again whenever a local model starts loading.
    pub enabled: bool,
    /// What the user picked: `true` closes the app, `false` keeps it.
    pub choices: BTreeMap<String, bool>,
    /// Apps seen using OpenMesh.
    pub clients: BTreeSet<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(default)]
pub struct Settings {
    pub port: u16,
    pub locale: Locale,
    pub providers: Vec<Credential>,
    pub profiles: Map<String, Value>,
    pub local_key_ref: Option<String>,
    pub ignis_hf_token_ref: Option<String>,
    pub publication_host: String,
    pub publication_port: u16,
    pub publications: Vec<Publication>,
    /// Route only to providers that do not train on what is sent (config `privacy.noTraining`).
    pub no_training: bool,
    /// Vault reference of the OpenMesh account session (cloud sign-in), when signed in.
    pub account_token_ref: Option<String>,
    pub optimizer: OptimizerSettings,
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
                String::from("mesh-go"),
                json!({
                    "defaultEffort": "balanced", "mode": "auto",
                    "candidates": [{"credential": LOCAL_ID, "model": model, "enabled": true}]
                }),
            )]),
            local_key_ref: None,
            ignis_hf_token_ref: None,
            publication_host: String::from("127.0.0.1"),
            publication_port: 11473,
            publications: Vec::new(),
            no_training: false,
            account_token_ref: None,
            optimizer: OptimizerSettings::default(),
        }
    }
}

/// Ids the virtual models had before they were renamed (docs/DECISIONS.md D19 and D23).
const LEGACY_MODEL_IDS: [(&str, &str); 4] = [
    ("modal-m1.0-pro", "mesh-go"),
    ("titan-t1-ultra", "mesh-pro"),
    ("mesh-s1", "kanata-3.1"),
    ("studio-v1-max", "kanata-3.1"),
];

/// Moves profiles saved under a legacy id to the current id. The current id wins when both exist.
pub fn migrate_legacy_ids(settings: &mut Settings) {
    for (legacy, id) in LEGACY_MODEL_IDS {
        if let Some(profile) = settings.profiles.remove(legacy) {
            settings.profiles.entry(id).or_insert(profile);
        }
    }
}

pub fn load(path: &Path) -> AppResult<Settings> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice::<Settings>(&bytes)
            .map(|mut settings| {
                migrate_legacy_ids(&mut settings);
                settings
            })
            .map_err(|_| "settings"),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_legacy_profile_ids_to_the_current_ids() {
        let mut settings: Settings = serde_json::from_value(json!({
            "profiles": {
                "modal-m1.0-pro": {"mode": "direct"},
                "titan-t1-ultra": {"mode": "auto"},
                "mesh-pro": {"mode": "priority"}
            }
        }))
        .unwrap();
        migrate_legacy_ids(&mut settings);
        assert_eq!(settings.profiles["mesh-go"]["mode"], "direct");
        assert_eq!(settings.profiles["mesh-pro"]["mode"], "priority");
        assert!(!settings.profiles.contains_key("modal-m1.0-pro"));
        assert!(!settings.profiles.contains_key("titan-t1-ultra"));
    }

    #[test]
    fn moves_both_old_media_ids_to_kanata_and_prefers_the_newer_one() {
        let mut settings: Settings = serde_json::from_value(json!({
            "profiles": {
                "studio-v1-max": {"mode": "direct"},
                "mesh-s1": {"mode": "auto"}
            }
        }))
        .unwrap();
        migrate_legacy_ids(&mut settings);
        assert_eq!(settings.profiles["kanata-3.1"]["mode"], "auto");
        assert!(!settings.profiles.contains_key("mesh-s1"));
        assert!(!settings.profiles.contains_key("studio-v1-max"));
    }
}
