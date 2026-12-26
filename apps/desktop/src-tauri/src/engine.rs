use reqwest::{
    Method,
    blocking::{Client, Response},
};
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};

use crate::{AppResult, process::Sidecar, storage::random_id};

pub struct Engine {
    pub origin: String,
    pub token: String,
    child: Sidecar,
}

pub struct EngineTarget {
    origin: String,
    token: String,
    http: Client,
}

impl EngineTarget {
    pub fn require_hf_memory(&self) -> AppResult<()> {
        let account = self.request(Method::GET, "/motor/hf/conta", &[], None)?;
        if account["somente_memoria"] != true {
            return Err("engine");
        }
        Ok(())
    }

    pub fn restore_hf_token(&self, token: &str) -> AppResult<()> {
        self.require_hf_memory()?;
        self.request(
            Method::POST,
            "/motor/hf/conta",
            &[],
            Some(&json!({ "token": token, "restaurar": true })),
        )?;
        Ok(())
    }

    pub fn request(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&Value>,
    ) -> AppResult<Value> {
        self.send(method, path, query, body, None)?
            .error_for_status()
            .and_then(|res| res.json())
            .map_err(|_| "engine")
    }

    pub fn send(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&Value>,
        timeout: Option<Duration>,
    ) -> AppResult<Response> {
        let request = self
            .http
            .request(method, format!("{}{path}", self.origin))
            .bearer_auth(&self.token)
            .query(query);
        let timeout = timeout.or_else(|| {
            matches!(path, "/motor/carregar" | "/motor/modelos/carregar")
                .then(|| Duration::from_secs(600))
        });
        let request = match timeout {
            Some(timeout) => request.timeout(timeout),
            None => request,
        };
        let request = match body {
            Some(body) => request.json(body),
            None => request,
        };
        request.send().map_err(|_| "engine")
    }
}

/// Where Ignis writes why an engine or a model failed to open. Keeps the previous run too.
fn log_file(data: &Path) -> Stdio {
    let path = data.join("ignis.log");
    let _ = fs::rename(&path, data.join("ignis.old.log"));
    File::create(path).map_or_else(|_| Stdio::null(), Stdio::from)
}

impl Engine {
    pub fn start(binary: &Path, data: &Path) -> AppResult<Self> {
        fs::create_dir_all(data).map_err(|_| "engine")?;
        let token = random_id("ignis-")?;
        let mut command = Command::new(binary);
        for (key, _) in std::env::vars_os() {
            if key
                .to_string_lossy()
                .to_ascii_uppercase()
                .starts_with("OPENMESH_EXECUTOR_")
            {
                command.env_remove(key);
            }
        }
        command
            .args(["servir", "--embutido", "--pasta"])
            .arg(data)
            .args(["--porta", "0", "--pai", &std::process::id().to_string()])
            .env("IGNIS_TOKEN", &token)
            .env("NO_COLOR", "1");
        #[cfg(target_os = "windows")]
        if let Some(directory) = binary.parent() {
            let existing = std::env::var_os("PATH").unwrap_or_default();
            let paths =
                std::iter::once(directory.join("vcrt")).chain(std::env::split_paths(&existing));
            command.env("PATH", std::env::join_paths(paths).map_err(|_| "engine")?);
        }
        // https://github.com/kaikydev1-jpg/Ignis/blob/v0.5.0/CONTRATO_VALKODE.md#7-modo-embutido-sem-janela-desde-a-050
        let (child, ready) =
            Sidecar::launch(&mut command, None, log_file(data), |_| {}).map_err(|_| "engine")?;
        let port = ready["porta"]
            .as_u64()
            .filter(|port| (1..=65535).contains(port))
            .ok_or("engine")?;
        let origin = format!("http://127.0.0.1:{port}");
        if ready["ignis"] != "pronto"
            || ready["api"] != 1
            || ready["token"] != true
            || ready["pid"] != child.pid()
            || ready["endereco"] != format!("{origin}/v1")
        {
            return Err("engine");
        }
        Ok(Self {
            origin,
            token,
            child,
        })
    }

    pub fn online(&mut self) -> bool {
        self.child.online()
    }

    pub fn request(
        &self,
        http: &Client,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&Value>,
    ) -> AppResult<Value> {
        self.target(http).request(method, path, query, body)
    }

    pub fn target(&self, http: &Client) -> EngineTarget {
        EngineTarget {
            origin: self.origin.clone(),
            token: self.token.clone(),
            http: http.clone(),
        }
    }

    pub fn status(&self, http: &Client, cpu: f32) -> AppResult<Value> {
        let state = self.request(http, Method::GET, "/motor/estado", &[], None)?;
        let now = &state["ao_vivo"];
        let phase = match state["fase"].as_str() {
            Some("pronto") => "ready",
            Some("carregando") => "loading",
            Some("preparando" | "testando") => "preparing",
            Some("pausado") => "paused",
            _ => "idle",
        };
        Ok(without_nulls(json!({
            "kind": "ignis", "phase": phase, "needsPreparation": state["precisa_preparar"],
            "gpu": named(&state["placa"], &["nome"]).or_else(|| state["vram"]["placa"].as_str()),
            "vramTotalMb": now["vram_total_mb"].as_u64().or_else(|| state["vram"]["total_mb"].as_u64()),
            "vramFreeMb": now["vram_livre_mb"].as_u64().or_else(|| state["vram"]["livre_mb"].as_u64()),
            "ramTotalMb": now["ram_total_mb"], "ramFreeMb": now["ram_livre_mb"],
            "cpuPercent": cpu.round(), "engine": named(&state["motor"], &["nome", "variante", "id"]),
            "loadedModel": named(&state["modelo"], &["nome", "modelo", "id"]), "tokensPerSecond": state["velocidade"]["geracao_tps"],
            "readingTokensPerSecond": state["velocidade"]["leitura_tps"],
        })))
    }
}

pub fn client() -> AppResult<Client> {
    Client::builder()
        .timeout(Duration::from_secs(5))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "service")
}

pub fn named<'a>(value: &'a Value, fields: &[&str]) -> Option<&'a str> {
    value
        .as_str()
        .or_else(|| fields.iter().find_map(|field| value[field].as_str()))
}

pub fn without_nulls(mut data: Value) -> Value {
    if let Some(fields) = data.as_object_mut() {
        fields.retain(|_, value| !value.is_null());
    }
    data
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_messages_stay_in_a_file_for_this_run_and_the_previous_one() {
        let data = std::env::temp_dir().join(random_id("log-").expect("id"));
        fs::create_dir_all(&data).expect("folder");
        for text in ["first", "second", "third"] {
            let (shell, flag) = if cfg!(windows) {
                ("cmd", "/C")
            } else {
                ("sh", "-c")
            };
            Command::new(shell)
                .args([flag, &format!("echo {text} 1>&2")])
                .stderr(log_file(&data))
                .status()
                .expect("shell");
        }
        let read = |name| fs::read_to_string(data.join(name)).expect("log");
        assert_eq!(read("ignis.log").trim(), "third");
        assert_eq!(read("ignis.old.log").trim(), "second");
        fs::remove_dir_all(data).expect("cleanup");
    }
}
