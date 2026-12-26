use reqwest::{Method, Url, blocking::Client};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use sysinfo::System;

use crate::{
    AppResult,
    cloud::{self, Cloud},
    engine::{self, Engine, without_nulls},
    process::Sidecar,
    storage::{self, Credential, LOCAL_ID, Locale, OptimizerSettings, Settings},
};

const LOCAL_KEY_ENV: &str = "OPENMESH_DESKTOP_API_KEY";
const VIRTUAL_MODELS: [&str; 3] = ["mesh-go", "mesh-pro", "kanata-3.1"];
const LOCAL_OLLAMA: &str = "http://127.0.0.1:11434";
/// Inspector routes the webview may reach through the `inspector` command.
const INSPECTOR_ROUTES: [(&str, &str); 7] = [
    ("GET", "providers/models"),
    ("GET", "usage"),
    ("GET", "usage/summary"),
    ("GET", "budgets"),
    ("PUT", "budgets"),
    ("GET", "license"),
    ("POST", "license"),
];

/// The production cloud (apps/server, deployed by the Cloud deploy workflow). The public key is
/// served at `{CLOUD_ORIGIN}/v1/licenses/public-key`; it only checks license tokens.
const CLOUD_ORIGIN: &str = "https://openmesh.trama-kaiky.workers.dev";
const CLOUD_PUBLIC_KEY: &str = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA4fqKg6IJ3KC3IgjTzjScuVCjTdEfF+BJxHRONEfadZM=\n-----END PUBLIC KEY-----\n";

/// Where the Pro license server lives. Runtime env wins over the value baked in at build time,
/// which wins over the production cloud.
fn license_server() -> Option<Value> {
    let read = |name: &str, baked: Option<&str>| {
        std::env::var(name)
            .ok()
            .or_else(|| baked.map(str::to_owned))
            .filter(|value| !value.trim().is_empty())
    };
    let public_key = read(
        "OPENMESH_LICENSE_PUBLIC_KEY",
        option_env!("OPENMESH_LICENSE_PUBLIC_KEY").or(Some(CLOUD_PUBLIC_KEY)),
    )?;
    let server_url = read(
        "OPENMESH_LICENSE_SERVER",
        option_env!("OPENMESH_LICENSE_SERVER").or(Some(CLOUD_ORIGIN)),
    )?;
    Some(json!({ "publicKey": public_key, "serverUrl": server_url }))
}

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
    license: Arc<Mutex<String>>,
    /// Bearer key of the running Core, for Inspector calls.
    auth: Option<String>,
    cpu: System,
    http: Client,
    publication_listening: bool,
    private_addresses: Vec<String>,
    /// What the last run of the optimizer closed.
    pub optimized: Option<Value>,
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
            license: Arc::new(Mutex::new(String::from("unavailable"))),
            auth: None,
            cpu,
            http: engine::client()?,
            publication_listening: false,
            private_addresses: Vec::new(),
            optimized: None,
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
            let mut entry = credential.sanitized(state);
            // Quota and data policy come from the Core's live status (docs/INSPECTOR_API.md).
            if let Some(status) = status {
                entry["requestsRemaining"] = status["quota"]["requestsRemaining"].clone();
                entry["training"] = status["dataPolicy"]["training"].clone();
                entry["prototypeOnly"] = status["dataPolicy"]["prototypeOnly"].clone();
                entry["termsUrl"] = status["dataPolicy"]["termsUrl"].clone();
            }
            without_nulls(entry)
        }));
        let latest = self.latest.lock().ok().and_then(|latest| latest.clone());
        let license = match self.license.lock() {
            Ok(state) if online => state.clone(),
            _ => String::from("unavailable"),
        };
        // Closing other apps is only implemented for Windows.
        let optimizer = cfg!(windows).then(|| {
            without_nulls(json!({
                "enabled": self.settings.optimizer.enabled,
                "clientKnown": !self.settings.optimizer.clients.is_empty(),
                "last": self.optimized,
            }))
        });
        without_nulls(json!({
            "optimizer": optimizer,
            "online": online, "port": self.settings.port, "locale": self.settings.locale,
            "publication": {
                "listening": online && self.publication_listening, "addresses": self.private_addresses,
                "host": self.settings.publication_host, "port": self.settings.publication_port,
                "grants": self.settings.publications.iter().map(|p| json!({"id": p.id, "models": p.models, "allLocal": p.all_local})).collect::<Vec<_>>(),
            },
            "hasLocalKey": self.settings.local_key_ref.is_some(), "providers": providers,
            "profiles": self.settings.profiles, "latest": latest, "engine": engine_status,
            "inspector": online, "license": license, "noTraining": self.settings.no_training,
            "cloudUrl": license_server().map(|server| server["serverUrl"].clone()), "signedIn": self.settings.account_token_ref.is_some(),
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
            .and_then(|binary| Engine::start(binary, &self.ignis_home()).ok());
        if let Some(reference) = &self.settings.ignis_hf_token_ref
            && let Ok(token) = storage::read_secret(reference)
            && let Ok(target) = self.engine_target()
        {
            let _ = target.restore_hf_token(&token);
        }
    }

    pub fn ignis_home(&self) -> PathBuf {
        self.data_dir.join("ignis")
    }

    pub fn set_ignis_hf_token(&mut self, token: &str) -> AppResult<Value> {
        let target = self.engine_target()?;
        target.require_hf_memory()?;
        let previous = self.settings.ignis_hf_token_ref.as_deref();
        let previous_token = previous
            .map(storage::read_secret)
            .transpose()?
            .unwrap_or_default();
        let reference = (!token.is_empty())
            .then(|| storage::store_secret(token))
            .transpose()?;
        let change = target
            .send(
                Method::POST,
                "/motor/hf/conta",
                &[],
                Some(&json!({ "token": token })),
                Some(Duration::from_secs(30)),
            )
            .and_then(|response| {
                let status = response.status();
                let body = response.json::<Value>().map_err(|_| "engine")?;
                Ok((status, body))
            });
        let (status, body) = match change {
            Ok(result) => result,
            Err(reason) => {
                let _ = target.restore_hf_token(&previous_token);
                let _ = storage::delete_secret(reference.as_deref());
                return Err(reason);
            }
        };
        if !status.is_success() {
            let _ = storage::delete_secret(reference.as_deref());
            return Ok(json!({ "status": status.as_u16(), "corpo": body }));
        }
        let mut next = self.settings.clone();
        let old = std::mem::replace(&mut next.ignis_hf_token_ref, reference.clone());
        if let Err(reason) = storage::persist(&self.settings_file(), &next) {
            let _ = target.restore_hf_token(&previous_token);
            let _ = storage::delete_secret(reference.as_deref());
            return Err(reason);
        }
        self.settings = next;
        let _ = storage::delete_secret(old.as_deref());
        Ok(json!({ "status": status.as_u16(), "corpo": body }))
    }

    fn start_core(&mut self) -> AppResult<()> {
        let mut command = Command::new(&self.core_binary);
        let latest = self.latest.clone();
        let health = self.health.clone();
        let license = self.license.clone();
        if let Ok(mut statuses) = health.lock() {
            statuses.clear();
        }
        let input = self.core_input()?;
        let (child, ready) = Sidecar::launch(
            &mut command,
            Some(&input),
            Stdio::null(),
            move |message| {
                if message["openmesh"] == "status"
                    && let Ok(mut health) = health.lock()
                    && let Some(statuses) = message["credentials"].as_array()
                {
                    health.clone_from(statuses);
                }
                if message["openmesh"] == "status"
                    && let Some(state) = message["license"].as_str()
                    && let Ok(mut license) = license.lock()
                {
                    state.clone_into(&mut license);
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
            },
        )?;
        if ready["openmesh"] != "ready" || ready["port"] != self.settings.port {
            return Err("service");
        }
        self.publication_listening = ready["publicationUrl"].is_string();
        self.private_addresses = ready["privateAddresses"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|ip| ip.as_str().map(str::to_owned))
            .collect();
        self.core = Some(child);
        self.auth = input["env"][LOCAL_KEY_ENV].as_str().map(str::to_owned);
        self.intended_online = true;
        Ok(())
    }

    /// What an Inspector call needs, read under the lock so the HTTP call can run without it.
    pub fn inspector_target(&mut self) -> AppResult<Inspector> {
        if !self.core.as_mut().is_some_and(Sidecar::online) {
            return Err("service");
        }
        Ok(Inspector {
            origin: format!("http://127.0.0.1:{}", self.settings.port),
            auth: self.auth.clone().ok_or("service")?,
            http: self.http.clone(),
            license: self.license.clone(),
        })
    }

    /// The account server: the same Worker that serves licenses.
    pub fn cloud(&self) -> AppResult<Cloud> {
        let origin = license_server()
            .and_then(|server| server["serverUrl"].as_str().map(str::to_owned))
            .filter(|url| valid_endpoint(url))
            .ok_or("accountUnavailable")?;
        let token = match &self.settings.account_token_ref {
            Some(reference) => Some(storage::read_secret(reference)?),
            None => None,
        };
        Ok(Cloud {
            origin: origin.trim_end_matches('/').to_owned(),
            token,
            http: cloud::client()?,
        })
    }

    /// Keeps the session token in the system vault; settings only hold its reference.
    pub fn set_account_token(&mut self, token: Option<&str>) -> AppResult<()> {
        let reference = token.map(storage::store_secret).transpose()?;
        let mut next = self.settings.clone();
        let old = std::mem::replace(&mut next.account_token_ref, reference.clone());
        if let Err(reason) = storage::persist(&self.settings_file(), &next) {
            let _ = storage::delete_secret(reference.as_deref());
            return Err(reason);
        }
        self.settings = next;
        storage::delete_secret(old.as_deref())
    }

    pub fn set_privacy(&mut self, no_training: bool) -> AppResult<()> {
        let mut next = self.settings.clone();
        next.no_training = no_training;
        self.apply_settings(next)
    }

    /// The ports where other apps reach OpenMesh.
    pub fn ports(&self) -> [u16; 2] {
        [self.settings.port, self.settings.publication_port]
    }

    pub fn set_optimizer(
        &mut self,
        enabled: bool,
        choices: BTreeMap<String, bool>,
    ) -> AppResult<OptimizerSettings> {
        if choices.len() > 1000 || choices.keys().any(|id| id.len() > 1000) {
            return Err("invalid");
        }
        let mut next = self.settings.clone();
        next.optimizer.enabled = enabled;
        next.optimizer.choices.extend(choices);
        storage::persist(&self.settings_file(), &next)?;
        self.settings = next;
        Ok(self.settings.optimizer.clone())
    }

    pub fn remember_clients(&mut self, clients: BTreeSet<String>) -> AppResult<()> {
        if clients.is_subset(&self.settings.optimizer.clients) {
            return Ok(());
        }
        let mut next = self.settings.clone();
        next.optimizer.clients.extend(clients);
        storage::persist(&self.settings_file(), &next)?;
        self.settings = next;
        Ok(())
    }

    pub fn shutting_down(&self) -> bool {
        self.shutting_down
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

    pub fn publishable_models(&mut self) -> AppResult<Vec<Value>> {
        self.core
            .as_mut()
            .ok_or("service")?
            .request(json!({"action":"inventory"}))?
            .as_array()
            .cloned()
            .ok_or("engine")
    }

    fn update_grants(&mut self, next: &Settings) -> AppResult<()> {
        let grants = Self::publication_grants(next)?;
        let reply = self
            .core
            .as_mut()
            .ok_or("service")?
            .request(json!({"action":"grants","grants":grants}))?;
        self.publication_listening = reply.as_bool().ok_or("service")?;
        if !next.publications.is_empty() && !self.publication_listening {
            return Err("publicationBind");
        }
        Ok(())
    }

    pub fn publish_models(&mut self, mut models: Vec<String>, all_local: bool) -> AppResult<Value> {
        if !self.core.as_mut().is_some_and(Sidecar::online) {
            return Err("service");
        }
        models.sort();
        models.dedup();
        let installed = self.publishable_models()?;
        if (models.is_empty() && !all_local)
            || !models.iter().all(|id| {
                installed.iter().any(|m| {
                    m["id"].as_str() == Some(id.as_str())
                        && m["reason"].is_null()
                        && (!all_local || m["billing"] == "paid")
                })
            })
        {
            return Err("invalid");
        }
        let key = storage::random_id("om-pub-")?;
        let id = storage::random_id("pub-")?;
        let reference = storage::store_secret(&key)?;
        let mut next = self.settings.clone();
        next.publications.push(storage::Publication {
            all_local,
            id: id.clone(),
            models,
            secret_ref: reference.clone(),
        });
        let path = self.settings_file();
        if let Err(reason) = storage::persist(&path, &next) {
            let _ = storage::delete_secret(Some(&reference));
            return Err(reason);
        }
        if let Err(reason) = self.update_grants(&next) {
            self.core = None;
            storage::persist(&path, &self.settings)?;
            let _ = storage::delete_secret(Some(&reference));
            let _ = self.start();
            return Err(reason);
        }
        self.settings = next;
        Ok(json!({ "id": id, "key": key }))
    }

    pub fn revoke_publication(&mut self, id: &str) -> AppResult<()> {
        let mut next = self.settings.clone();
        let Some(index) = next.publications.iter().position(|p| p.id == id) else {
            return Ok(());
        };
        let removed = next.publications.remove(index);
        storage::persist(&self.settings_file(), &next)?;
        let was_online = self.core.as_mut().is_some_and(Sidecar::online);
        let reload = was_online && self.update_grants(&next).is_err();
        self.settings = next;
        let restart = if reload {
            self.core = None;
            self.start()
        } else {
            Ok(())
        };
        storage::delete_secret(Some(&removed.secret_ref))?;
        restart
    }

    pub fn set_publication_address(&mut self, host: String, port: u16) -> AppResult<()> {
        let ip: std::net::Ipv4Addr = host.parse().map_err(|_| "invalid")?;
        let [a, b, _, _] = ip.octets();
        if !(ip == std::net::Ipv4Addr::LOCALHOST
            || ip.is_private()
            || (a == 100 && (64..128).contains(&b)))
            || port == self.settings.port
            || port == 0
        {
            return Err("invalid");
        }
        let mut next = self.settings.clone();
        next.publication_host = ip.to_string();
        next.publication_port = port;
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
        let check_publication = !next.publications.is_empty()
            && (next.publication_host != self.settings.publication_host
                || next.publication_port != self.settings.publication_port
                || next.publications != self.settings.publications);
        let path = self.settings_file();
        storage::persist(&path, &next)?;
        let previous = std::mem::replace(&mut self.settings, next);
        if self.core.as_mut().is_some_and(Sidecar::online) {
            self.core = None;
            let started = self.start().and({
                if check_publication && !self.publication_listening {
                    Err("publicationBind")
                } else {
                    Ok(())
                }
            });
            if let Err(reason) = started {
                self.core = None;
                self.settings = previous;
                storage::persist(&path, &self.settings)?;
                let _ = self.start();
                return Err(reason);
            }
        }
        Ok(())
    }

    fn publication_grants(settings: &Settings) -> AppResult<Vec<Value>> {
        settings
            .publications
            .iter()
            .map(|p| {
                let key = storage::read_secret(&p.secret_ref)?;
                Ok(json!({ "key": key, "models": p.models, "allLocal": p.all_local }))
            })
            .collect::<AppResult<_>>()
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
        let grants = Self::publication_grants(&self.settings)?;
        Ok(without_nulls(json!({
            "publication": { "host": self.settings.publication_host, "port": self.settings.publication_port, "grants": grants },
            "config": { "locale": self.settings.locale, "credentials": credentials, "profiles": profiles,
                "server": { "port": self.settings.port, "apiKeyEnv": LOCAL_KEY_ENV, "exposeRealModelHeaders": false },
                "privacy": { "noTraining": self.settings.no_training },
            },
            "env": env,
            "embedded": self.ignis.as_ref().map(|ignis| json!({ "origin": ignis.origin, "token": ignis.token })),
            "dataDir": self.data_dir.join("pro"),
            "license": license_server(),
        })))
    }

    pub fn prepare_engine(&self) -> AppResult<()> {
        self.ignis_request(Method::POST, "/motor/preparar", &[], None)
            .map(|_| ())
    }

    pub fn engine_target(&self) -> AppResult<engine::EngineTarget> {
        Ok(self.ignis.as_ref().ok_or("engine")?.target(&self.http))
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

pub struct Inspector {
    origin: String,
    auth: String,
    http: Client,
    license: Arc<Mutex<String>>,
}

impl Inspector {
    /// Calls an allowlisted `/openmesh/*` route of the running Core and returns its JSON.
    pub fn call(
        &self,
        method: &str,
        path: &str,
        query: &Map<String, Value>,
        body: Option<&Value>,
    ) -> AppResult<Value> {
        if !INSPECTOR_ROUTES.contains(&(method, path)) {
            return Err("invalid");
        }
        let method = Method::from_bytes(method.as_bytes()).map_err(|_| "invalid")?;
        let pairs: Vec<(&str, String)> = query
            .iter()
            .filter_map(|(key, value)| match value {
                Value::String(text) => Some((key.as_str(), text.clone())),
                Value::Number(number) => Some((key.as_str(), number.to_string())),
                _ => None,
            })
            .collect();
        let mut request = self
            .http
            .request(method, format!("{}/openmesh/{path}", self.origin))
            .bearer_auth(&self.auth)
            .query(&pairs);
        if path == "providers/models" {
            request = request.timeout(Duration::from_secs(15));
        }
        if path == "license" {
            // Activation waits on the license server.
            request = request.timeout(Duration::from_secs(30));
        }
        if let Some(body) = body {
            request = request.json(body);
        }
        let response = request.send().map_err(|_| "service")?;
        let ok = response.status().is_success();
        let data: Value = response.json().map_err(|_| "service")?;
        if !ok {
            return Err(inspector_error(
                data["error"]["code"].as_str().unwrap_or(""),
            ));
        }
        if path == "license"
            && let Some(state) = data["state"].as_str()
            && let Ok(mut license) = self.license.lock()
        {
            state.clone_into(&mut license);
        }
        Ok(data)
    }
}

impl Inspector {
    /// Kanata 3.1 media jobs on the running Core: create one (`job`) or read one (`id`).
    pub fn media(&self, id: Option<&str>, job: Option<&Value>) -> AppResult<Value> {
        let request = match (id, job) {
            (None, Some(job)) => self
                .http
                .post(format!("{}/v1/media/jobs", self.origin))
                .json(job),
            (Some(id), None) if valid_job_id(id) => {
                self.http.get(format!("{}/v1/media/jobs/{id}", self.origin))
            }
            _ => return Err("invalid"),
        };
        // Submitting waits on the media provider's queue.
        let response = request
            .bearer_auth(&self.auth)
            .timeout(Duration::from_secs(60))
            .send()
            .map_err(|_| "service")?;
        let ok = response.status().is_success();
        let data: Value = response.json().map_err(|_| "service")?;
        if ok {
            return Ok(data);
        }
        Err(match data["error"]["code"].as_str().unwrap_or("") {
            "budget_blocked" => "budgetBlocked",
            "no_media_provider" => "mediaUnavailable",
            "job_not_found" => "mediaJobExpired",
            "auth" => "mediaAuth",
            "no_credit" => "mediaCredit",
            "invalid_body" => "invalid",
            _ => "mediaFailed",
        })
    }
}

fn valid_job_id(id: &str) -> bool {
    id.strip_prefix("mediajob_").is_some_and(|rest| {
        rest.len() == 36 && rest.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
    })
}

/// Inspector error codes (docs/INSPECTOR_API.md) as keys under `ui.error`.
fn inspector_error(code: &str) -> &'static str {
    match code {
        "pro_required" => "proRequired",
        "pro_unavailable" => "proUnavailable",
        "license_invalid" => "licenseInvalid",
        "license_revoked" => "licenseRevoked",
        "activation_limit" => "activationLimit",
        "license_unreachable" => "licenseUnreachable",
        "invalid_body" | "invalid_query" => "invalid",
        _ => "service",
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

    /// Answers one HTTP request with `status` and `body`, and hands back the raw request text.
    fn one_shot(status: &str, body: &'static str) -> (String, std::thread::JoinHandle<String>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let status = status.to_owned();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0u8; 4096];
            let read = stream.read(&mut buffer).unwrap();
            let reply = format!(
                "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(reply.as_bytes()).unwrap();
            String::from_utf8_lossy(&buffer[..read]).into_owned()
        });
        (origin, handle)
    }

    fn inspector(origin: String) -> Inspector {
        Inspector {
            origin,
            auth: "om-test".into(),
            http: engine::client().unwrap(),
            license: Arc::new(Mutex::new("inactive".into())),
        }
    }

    #[test]
    fn media_jobs_go_to_the_core_with_its_key_and_check_the_job_id() {
        let target = inspector("http://127.0.0.1:9".into());
        assert_eq!(target.media(Some("../v1/chat"), None), Err("invalid"));
        assert_eq!(target.media(None, None), Err("invalid"));
        let (origin, server) = one_shot("202 Accepted", r#"{"id":"mediajob_1","status":"queued"}"#);
        let job = json!({ "kind": "video", "prompt": "a fox" });
        assert_eq!(
            inspector(origin).media(None, Some(&job)).unwrap()["status"],
            "queued"
        );
        let request = server.join().unwrap();
        assert!(request.starts_with("POST /v1/media/jobs "));
        assert!(
            request
                .to_ascii_lowercase()
                .contains("authorization: bearer om-test")
        );
        let (origin, _server) = one_shot(
            "402 Payment Required",
            r#"{"error":{"message":"x","type":"x","code":"budget_blocked","param":null}}"#,
        );
        assert_eq!(
            inspector(origin).media(None, Some(&job)),
            Err("budgetBlocked")
        );
    }

    #[test]
    fn inspector_refuses_routes_outside_the_allowlist() {
        let target = inspector("http://127.0.0.1:9".into());
        for (method, path) in [
            ("GET", "status"),
            ("DELETE", "budgets"),
            ("POST", "../v1/chat/completions"),
        ] {
            assert_eq!(target.call(method, path, &Map::new(), None), Err("invalid"));
        }
    }

    #[test]
    fn inspector_sends_the_core_key_and_records_the_license_state() {
        let (origin, server) = one_shot("200 OK", r#"{"state":"active","plan":"pro"}"#);
        let target = inspector(origin);
        let body = json!({ "key": "OM-TEST" });
        let data = target
            .call("POST", "license", &Map::new(), Some(&body))
            .unwrap();
        assert_eq!(data["state"], "active");
        assert_eq!(*target.license.lock().unwrap(), "active");
        let request = server.join().unwrap();
        assert!(request.starts_with("POST /openmesh/license "));
        assert!(
            request
                .to_ascii_lowercase()
                .contains("authorization: bearer om-test")
        );
    }

    #[test]
    fn inspector_maps_error_codes_to_dashboard_keys() {
        let (origin, server) = one_shot(
            "402 Payment Required",
            r#"{"error":{"message":"x","type":"x","code":"pro_required","param":null}}"#,
        );
        let query = Map::from_iter([("limit".to_owned(), json!(200))]);
        assert_eq!(
            inspector(origin).call("GET", "usage", &query, None),
            Err("proRequired")
        );
        assert!(
            server
                .join()
                .unwrap()
                .starts_with("GET /openmesh/usage?limit=200 ")
        );
    }

    #[test]
    fn profile_input_cannot_persist_unrecognized_fields() {
        let data = tempfile::tempdir().unwrap();
        let directory = data.path().to_owned();
        let mut desktop = Desktop::new(directory.clone(), directory.join("core"), None).unwrap();
        let input = json!({ "mode": "auto", "defaultEffort": "balanced", "candidates": [], "secret": "fixture" });
        assert_eq!(
            desktop.save_profile("mesh-go".into(), input),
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
        let profile = settings.profiles.get_mut("mesh-go").unwrap();
        profile["lockedModel"] = json!({"credential": "paid", "model": "example"});
        profile["mode"] = json!("direct");
        assert_eq!(validate_profiles(&settings), Err("invalid"));
        remove_candidate(settings.profiles.get_mut("mesh-go").unwrap(), "paid");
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
