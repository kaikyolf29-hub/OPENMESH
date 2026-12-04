use reqwest::{Method, Url, blocking::Client};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    path::PathBuf,
    process::Command,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use sysinfo::System;

use crate::{
    AppResult,
    engine::{self, Engine, without_nulls},
    process::Sidecar,
    storage::{self, Credential, LOCAL_ID, Locale, Settings},
};

const LOCAL_KEY_ENV: &str = "OPENMESH_DESKTOP_API_KEY";
const VIRTUAL_MODELS: [&str; 3] = ["modal-m1.0-pro", "titan-t1-ultra", "studio-v1-max"];
const LOCAL_OLLAMA: &str = "http://127.0.0.1:11434";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInput {
    id: String,
    provider: String,
    label: String,
    tier: String,
    base_url: Option<String>,
    secret: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ServerAction {
    Start,
    Stop,
    Restart,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Profile {
    default_effort: Effort,
    mode: ProfileMode,
    candidates: Vec<Candidate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    locked_model: Option<LockedModel>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum ProfileMode {
    Auto,
    Priority,
    Direct,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Effort {
    Instant,
    Balanced,
    Deep,
    Max,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Intent {
    Chat,
    Code,
    Reasoning,
    LongContext,
    Vision,
    Image,
    Audio,
    Video,
    #[serde(rename = "3d")]
    ThreeD,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Candidate {
    credential: String,
    model: String,
    enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    intents: Option<Vec<Intent>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    efforts: Option<Vec<Effort>>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct LockedModel {
    credential: String,
    model: String,
}

pub struct Desktop {
    data_dir: PathBuf,
    core_binary: PathBuf,
    ignis_binary: Option<PathBuf>,
    pub settings: Settings,
    core: Option<Sidecar>,
    ignis: Option<Engine>,
    latest: Arc<Mutex<Option<Value>>>,
    health: Arc<Mutex<Vec<Value>>>,
    cpu: System,
    http: Client,
    intended_online: bool,
    shutting_down: bool,
    retry_at: Instant,
}

impl Desktop {
    pub fn new(
        data_dir: PathBuf,
        core_binary: PathBuf,
        ignis_binary: Option<PathBuf>,
    ) -> AppResult<Self> {
        let settings = storage::load(&data_dir.join("settings.json"))?;
        let mut cpu = System::new();
        cpu.refresh_cpu_usage();
        Ok(Self {
            data_dir,
            core_binary,
            ignis_binary,
            settings,
            core: None,
            ignis: None,
            latest: Arc::new(Mutex::new(None)),
            health: Arc::new(Mutex::new(Vec::new())),
            cpu,
            http: engine::client()?,
            intended_online: false,
            shutting_down: false,
            retry_at: Instant::now(),
        })
    }

    pub fn snapshot(&mut self) -> Value {
        self.cpu.refresh_cpu_usage();
        let cpu = self.cpu.global_cpu_usage();
        let online = self.core.as_mut().is_some_and(Sidecar::online);
        let runtime = if cfg!(target_os = "macos") {
            "ollama"
        } else {
            "ignis"
        };
        let engine_status = if runtime == "ollama" {
            self.ollama_status(cpu)
        } else {
            self.ignis
                .as_ref()
                .and_then(|engine| engine.status(&self.http, cpu).ok())
                .unwrap_or_else(
                    || json!({"kind": "ignis", "phase": "stopped", "cpuPercent": cpu.round()}),
                )
        };
        let mut providers = vec![json!({
            "id": LOCAL_ID, "provider": runtime, "label": if runtime == "ignis" { "Ignis" } else { "Ollama" },
            "tier": "local", "managed": true, "hasSecret": false, "training": "no",
            "state": if engine_status["phase"] == "stopped" { "offline" } else { "available" },
        })];
        let health = self.health.lock().ok();
        providers.extend(self.settings.providers.iter().map(|credential| {
            let status = health
                .as_ref()
                .and_then(|entries| entries.iter().find(|entry| entry["id"] == credential.id));
            let state = if !online {
                "offline"
            } else {
                match status {
                    Some(entry) if entry["quotaExhausted"] == true => "limited",
                    Some(entry) if entry["circuit"]["state"] == "open" => "offline",
                    Some(entry)
                        if entry["circuit"]["state"] == "closed"
                            && entry["circuit"]["lastFailure"].is_null() =>
                    {
                        "available"
                    }
                    _ => "unknown",
                }
            };
            credential.sanitized(state)
        }));
        let latest = self.latest.lock().ok().and_then(|latest| latest.clone());
        without_nulls(json!({
            "online": online, "port": self.settings.port, "locale": self.settings.locale,
            "hasLocalKey": self.settings.local_key_ref.is_some(), "providers": providers,
            "profiles": self.settings.profiles, "latest": latest, "engine": engine_status,
            "inspector": false, "license": "unavailable",
        }))
    }

    pub fn start(&mut self) -> AppResult<()> {
        if self.core.as_mut().is_some_and(Sidecar::online) {
            return Ok(());
        }
        self.core = None;
        if self.ignis_needs_start() {
            self.start_ignis();
        }
        self.start_core()
    }

    fn ignis_needs_start(&mut self) -> bool {
        self.ignis_binary.is_some() && !self.ignis.as_mut().is_some_and(Engine::online)
    }

    fn start_ignis(&mut self) {
        self.ignis = None;
        self.ignis = self
            .ignis_binary
            .as_ref()
            .and_then(|binary| Engine::start(binary, &self.data_dir.join("ignis")).ok());
    }

    fn start_core(&mut self) -> AppResult<()> {
        let mut command = Command::new(&self.core_binary);
        let latest = self.latest.clone();
        let health = self.health.clone();
        if let Ok(mut statuses) = health.lock() {
            statuses.clear();
        }
        let input = self.core_input()?;
        let (child, ready) = Sidecar::launch(&mut command, Some(&input), move |message| {
            if message["openmesh"] == "status"
                && let Ok(mut health) = health.lock()
                && let Some(statuses) = message["credentials"].as_array()
            {
                health.clone_from(statuses);
            }
            if message["openmesh"] == "request"
                && let Ok(mut latest) = latest.lock()
            {
                let row = &message["record"];
                *latest = Some(without_nulls(json!({
                    "id": row["requestId"], "at": row["createdAt"], "model": row["virtualModel"],
                    "effort": row["effort"], "provider": row["finalProvider"], "realModel": row["finalModel"],
                    "status": row["status"], "latencyMs": row["latencyMs"],
                })));
            }
        })?;
        if ready["openmesh"] != "ready" || ready["port"] != self.settings.port {
            return Err("service");
        }
        self.core = Some(child);
        self.intended_online = true;
        Ok(())
    }

    pub fn stop(&mut self) {
        self.intended_online = false;
        self.core = None;
        self.ignis = None;
    }

    pub fn shutdown(&mut self) {
        self.shutting_down = true;
        self.stop();
    }

    pub fn supervise(&mut self) -> bool {
        if self.shutting_down {
            return false;
        }
        if !self.intended_online || Instant::now() < self.retry_at {
            return true;
        }
        let core_failed = !self.core.as_mut().is_some_and(Sidecar::online);
        let engine_failed = self.ignis_needs_start();
        if core_failed || engine_failed {
            let had_engine = self.ignis.is_some();
            if engine_failed {
                self.start_ignis();
            }
            // A failed first launch leaves a healthy Core serving its other providers.
            let engine_changed = engine_failed && (had_engine || self.ignis.is_some());
            let mut core_available = true;
            if core_failed || engine_changed {
                self.core = None;
                core_available = self.start_core().is_ok();
            }
            let state = if core_available && (!engine_failed || self.ignis.is_some()) {
                "restarted"
            } else {
                "restart_failed"
            };
            let component = if engine_failed { "ignis" } else { "core" };
            self.retry_at = Instant::now() + Duration::from_secs(8);
            let timestamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();
            let event = json!({"at": timestamp, "component": component, "result": state});
            let _ = std::fs::create_dir_all(&self.data_dir);
            let _ = std::fs::write(
                self.data_dir.join("sidecar-recovery.log"),
                event.to_string(),
            );
        }
        true
    }

    pub fn server_control(&mut self, action: ServerAction, port: u16) -> AppResult<()> {
        if matches!(action, ServerAction::Stop) {
            self.stop();
            return Ok(());
        }
        if port == 0 {
            return Err("invalid");
        }
        if matches!(action, ServerAction::Start)
            && port == self.settings.port
            && self.core.as_mut().is_some_and(Sidecar::online)
        {
            return Ok(());
        }
        let old = self.settings.clone();
        let mut next = old.clone();
        next.port = port;
        let was_online = self.core.as_mut().is_some_and(Sidecar::online);
        if port != old.port {
            storage::persist(&self.settings_file(), &next)?;
        }
        self.settings = next;
        self.core = None;
        if let Err(reason) = self.start() {
            if port != old.port {
                storage::persist(&self.settings_file(), &old)?;
            }
            self.settings = old;
            if was_online {
                let _ = self.start();
            }
            return Err(reason);
        }
        Ok(())
    }

    pub fn persist_locale(&mut self, locale: Locale) -> AppResult<()> {
        let mut next = self.settings.clone();
        next.locale = locale;
        storage::persist(&self.settings_file(), &next)?;
        self.settings = next;
        if let Some(core) = self.core.as_mut()
            && core.online()
        {
            core.send(&json!({"locale": locale}))?;
        }
        Ok(())
    }

    pub fn save_provider(&mut self, input: ProviderInput) -> AppResult<()> {
        let mut next = self.settings.clone();
        let view = input.secret.as_deref().filter(|key| !key.is_empty());
        if !valid_id(&input.id)
            || input.id == LOCAL_ID
            || !valid_id(&input.provider)
            || input.label.trim().is_empty()
            || input.label.len() > 120
            || !["free", "paid", "local"].contains(&input.tier.as_str())
            || view.is_some_and(|key| key.len() > 4096 || key.chars().any(char::is_control))
            || input
                .base_url
                .as_deref()
                .is_some_and(|url| !valid_endpoint(url))
        {
            return Err("invalid");
        }
        if matches!(input.provider.as_str(), "openai" | "anthropic" | "gemini")
            && input.tier != "paid"
        {
            return Err("invalid");
        }
        let previous = next.providers.iter().find(|old| old.id == input.id);
        let old_ref = previous.and_then(|old| old.secret_ref.clone());
        if old_ref.is_some()
            && view.is_none()
            && previous
                .is_some_and(|old| old.provider != input.provider || old.base_url != input.base_url)
        {
            return Err("credentialEndpoint");
        }
        let new_ref = view.map(storage::store_secret).transpose()?;
        let credential = Credential {
            id: input.id,
            provider: input.provider,
            label: input.label,
            tier: input.tier,
            base_url: input.base_url,
            secret_ref: new_ref.as_ref().or(old_ref.as_ref()).cloned(),
        };
        if let Some(old) = next
            .providers
            .iter_mut()
            .find(|old| old.id == credential.id)
        {
            *old = credential;
        } else {
            next.providers.push(credential);
        }
        if let Err(reason) = self.apply_settings(next) {
            let _ = storage::delete_secret(new_ref.as_deref());
            return Err(reason);
        }
        if new_ref.is_some() {
            storage::delete_secret(old_ref.as_deref())?;
        }
        Ok(())
    }

    pub fn remove_provider(&mut self, id: &str) -> AppResult<()> {
        let mut next = self.settings.clone();
        let old = next
            .providers
            .iter()
            .position(|credential| credential.id == id)
            .ok_or("invalid")?;
        let removed = next.providers.remove(old);
        for profile in next.profiles.values_mut() {
            remove_candidate(profile, id);
        }
        self.apply_settings(next)?;
        storage::delete_secret(removed.secret_ref.as_deref())
    }

    pub fn save_profile(&mut self, id: String, profile: Value) -> AppResult<()> {
        if !VIRTUAL_MODELS.contains(&id.as_str()) {
            return Err("invalid");
        }
        let profile: Profile = serde_json::from_value(profile).map_err(|_| "invalid")?;
        let mut next = self.settings.clone();
        next.profiles
            .insert(id, serde_json::to_value(profile).map_err(|_| "invalid")?);
        self.apply_settings(next)
    }

    pub fn generate_key(&mut self) -> AppResult<Value> {
        let key = storage::random_id("om-")?;
        let reference = storage::store_secret(&key)?;
        let mut next = self.settings.clone();
        let old = next.local_key_ref.replace(reference.clone());
        if let Err(reason) = self.apply_settings(next) {
            let _ = storage::delete_secret(Some(&reference));
            return Err(reason);
        }
        storage::delete_secret(old.as_deref())?;
        Ok(json!({ "key": key }))
    }

    pub fn revoke_key(&mut self) -> AppResult<()> {
        let mut next = self.settings.clone();
        let old = next.local_key_ref.take();
        if old.is_none() {
            return Ok(());
        }
        storage::persist(&self.settings_file(), &next)?;
        let was_online = self.core.as_mut().is_some_and(Sidecar::online);
        self.core = None;
        self.settings = next;
        let restart = if was_online { self.start() } else { Ok(()) };
        storage::delete_secret(old.as_deref())?;
        restart
    }

    fn settings_file(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }

    fn apply_settings(&mut self, next: Settings) -> AppResult<()> {
        validate_profiles(&next)?;
        let path = self.settings_file();
        storage::persist(&path, &next)?;
        let previous = std::mem::replace(&mut self.settings, next);
        if self.core.as_mut().is_some_and(Sidecar::online) {
            self.core = None;
            if let Err(reason) = self.start() {
                self.settings = previous;
                storage::persist(&path, &self.settings)?;
                let _ = self.start();
                return Err(reason);
            }
        }
        Ok(())
    }

    fn core_input(&self) -> AppResult<Value> {
        let auth = match &self.settings.local_key_ref {
            Some(reference) => storage::read_secret(reference)?,
            None => storage::random_id("om-")?,
        };
        let mut env = Map::from_iter([(LOCAL_KEY_ENV.to_owned(), Value::String(auth))]);
        let mut credentials = Vec::new();
        for (index, credential) in self.settings.providers.iter().enumerate() {
            let name = if let Some(reference) = &credential.secret_ref {
                let name = format!("OPENMESH_PROVIDER_{index}");
                env.insert(
                    name.clone(),
                    Value::String(storage::read_secret(reference)?),
                );
                Some(name)
            } else {
                None
            };
            credentials.push(without_nulls(json!({
                "id": credential.id, "provider": credential.provider, "label": credential.label,
                "tier": credential.tier, "baseUrl": credential.base_url, "apiKeyEnv": name,
            })));
        }
        let mut profiles = self.settings.profiles.clone();
        if let Some(ignis) = &self.ignis {
            credentials.push(json!({"id": LOCAL_ID, "provider": "ignis", "tier": "local", "baseUrl": format!("{}/v1", ignis.origin)}));
        } else if cfg!(target_os = "macos") {
            credentials.push(json!({"id": LOCAL_ID, "provider": "ollama", "tier": "local", "baseUrl": format!("{LOCAL_OLLAMA}/v1")}));
        } else {
            for profile in profiles.values_mut() {
                remove_candidate(profile, LOCAL_ID);
            }
        }
        Ok(without_nulls(json!({
            "config": { "locale": self.settings.locale, "credentials": credentials, "profiles": profiles,
                "server": { "port": self.settings.port, "apiKeyEnv": LOCAL_KEY_ENV, "exposeRealModelHeaders": false }
            },
            "env": env,
            "embedded": self.ignis.as_ref().map(|ignis| json!({ "origin": ignis.origin, "token": ignis.token })),
        })))
    }

    pub fn prepare_engine(&self) -> AppResult<()> {
        self.ignis_request(Method::POST, "/motor/preparar", &[], None)
            .map(|_| ())
    }

    pub fn ignis_request(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&Value>,
    ) -> AppResult<Value> {
        self.ignis
            .as_ref()
            .ok_or("engine")?
            .request(&self.http, method, path, query, body)
    }

    fn ollama_status(&self, cpu: f32) -> Value {
        let loaded = self
            .http
            .get(format!("{LOCAL_OLLAMA}/api/ps"))
            .send()
            .and_then(|response| response.error_for_status())
            .and_then(|response| response.json::<Value>());
        let available = loaded.is_ok();
        let model = loaded
            .ok()
            .and_then(|data| data["models"][0]["name"].as_str().map(str::to_owned));
        without_nulls(
            json!({ "kind": "ollama", "phase": if available { "ready" } else { "stopped" },
            "loadedModel": model, "cpuPercent": cpu.round() }),
        )
    }

    pub fn ollama_models(&self) -> AppResult<Value> {
        self.http
            .get(format!("{LOCAL_OLLAMA}/api/tags"))
            .send()
            .and_then(|response| response.error_for_status())
            .and_then(|response| response.json())
            .map_err(|_| "engine")
    }
}

fn valid_id(value: &str) -> bool {
    value.len() <= 64
        && value
            .as_bytes()
            .first()
            .is_some_and(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        && value.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || b"._-".contains(&byte)
        })
}

fn valid_endpoint(value: &str) -> bool {
    let Ok(url) = Url::parse(value) else {
        return false;
    };
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    (url.scheme() == "https" || (url.scheme() == "http" && loopback))
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && url.query().is_none()
}

fn remove_candidate(profile: &mut Value, id: &str) {
    if let Some(rows) = profile["candidates"].as_array_mut() {
        rows.retain(|row| row["credential"] != id);
    }
    if profile["lockedModel"]["credential"] == id
        && let Some(fields) = profile.as_object_mut()
    {
        fields.remove("lockedModel");
        fields.insert("mode".to_owned(), json!("auto"));
    }
}

fn validate_profiles(settings: &Settings) -> AppResult<()> {
    let known = |row: &Value, model: &str| {
        row["credential"].as_str().is_some_and(|id| {
            id == LOCAL_ID
                || settings.providers.iter().any(|provider| {
                    provider.id == id && (model != VIRTUAL_MODELS[0] || provider.tier != "paid")
                })
        }) && row["model"]
            .as_str()
            .is_some_and(|model| !model.trim().is_empty())
    };
    for (model, profile) in &settings.profiles {
        let mode = profile["mode"].as_str().ok_or("invalid")?;
        let rows = profile["candidates"].as_array().ok_or("invalid")?;
        if !VIRTUAL_MODELS.contains(&model.as_str())
            || !["auto", "priority", "direct"].contains(&mode)
            || rows.iter().any(|row| !known(row, model))
            || (mode == "direct" && !known(&profile["lockedModel"], model))
            || (!profile["lockedModel"].is_null() && !known(&profile["lockedModel"], model))
        {
            return Err("invalid");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_input_cannot_persist_unrecognized_fields() {
        let data = tempfile::tempdir().unwrap();
        let directory = data.path().to_owned();
        let mut desktop = Desktop::new(directory.clone(), directory.join("core"), None).unwrap();
        let input = json!({ "mode": "auto", "defaultEffort": "balanced", "candidates": [], "secret": "fixture" });
        assert_eq!(
            desktop.save_profile("modal-m1.0-pro".into(), input),
            Err("invalid")
        );
        assert!(!directory.join("settings.json").exists());
    }

    #[test]
    fn free_line_rejects_paid_credentials() {
        let mut settings = Settings::default();
        settings.providers.push(Credential {
            id: "paid".into(),
            provider: "openai".into(),
            label: "Example".into(),
            tier: "paid".into(),
            base_url: None,
            secret_ref: None,
        });
        let profile = settings.profiles.get_mut("modal-m1.0-pro").unwrap();
        profile["lockedModel"] = json!({"credential": "paid", "model": "example"});
        profile["mode"] = json!("direct");
        assert_eq!(validate_profiles(&settings), Err("invalid"));
        remove_candidate(settings.profiles.get_mut("modal-m1.0-pro").unwrap(), "paid");
        assert_eq!(validate_profiles(&settings), Ok(()));
    }

    #[test]
    fn provider_urls_require_https_outside_loopback_and_exclude_credentials() {
        assert!(valid_endpoint("http://127.0.0.1:9000/v1"));
        assert!(valid_endpoint("https://example.org/v1"));
        assert!(!valid_endpoint("http://example.org/v1"));
        assert!(!valid_endpoint("https://user:secret@example.org/v1"));
        assert!(!valid_endpoint("https://example.org/v1?token=fixture"));
    }
}
