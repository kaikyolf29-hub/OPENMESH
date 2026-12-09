use std::{
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};

use reqwest::{Method, Url};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{AppResult, engine::EngineTarget};

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub enum Input {
    Api {
        method: String,
        path: String,
        body: Option<Value>,
    },
    OpenLink {
        url: String,
    },
    OpenFolder {
        which: Folder,
    },
    #[serde(rename = "botoes_janela")]
    WindowButtons,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Folder {
    Modelos,
    Registros,
}

const READ_ROUTES: &[&str] = &[
    "/motor/versao",
    "/motor/estado",
    "/motor/motores",
    "/motor/modelos",
    "/motor/modelos/computador",
    "/motor/config",
    "/motor/hf/conta",
    "/motor/relatorio",
    "/motor/registro",
    "/motor/audio",
];

const WRITE_ROUTES: &[&str] = &[
    "/motor/preparar",
    "/motor/detectar",
    "/motor/pausar",
    "/motor/retomar",
    "/motor/parar",
    "/motor/motores/forcar",
    "/motor/modelos/baixar",
    "/motor/modelos/importar",
    "/motor/modelos/carregar",
    "/motor/modelos/descarregar",
    "/motor/modelos/padrao",
    "/motor/modelos/remover",
    "/motor/tarefas/cancelar",
    "/motor/carregar",
    "/motor/testar",
    "/motor/config",
    "/motor/hf/info",
    "/motor/hf/baixar",
    "/motor/audio/preparar",
    "/motor/audio/descarregar",
    "/motor/audio/teste",
    "/motor/audio/vozes",
    "/motor/audio/vozes/apagar",
    "/motor/atualizacoes/procurar",
    "/motor/atualizacoes/aplicar",
];

const SETTINGS: &[&str] = &[
    "descarregar_apos_min",
    "descarregar_apos_seg",
    "contexto_preferido",
    "contexto_automatico",
    "cache_kv",
    "procurar_atualizacoes",
    "somente_uso_comercial",
    "llama_server_proprio",
];

struct ApiRoute<'a> {
    method: Method,
    path: &'a str,
    query: Option<(&'static str, String)>,
    timeout: Option<Duration>,
}

impl<'a> ApiRoute<'a> {
    fn parse(method: &str, relative: &'a str, body: Option<&Value>) -> AppResult<Self> {
        let (path, query) = relative
            .split_once('?')
            .map_or((relative, None), |(path, query)| (path, Some(query)));
        let (method, key) = match (method, path) {
            ("GET", "/motor/hf/buscar") => (Method::GET, Some("q")),
            ("GET", "/motor/hf/repo") => (Method::GET, Some("repo")),
            ("GET", "/motor/modelos/memoria") => (Method::GET, Some("id")),
            ("GET", path) if READ_ROUTES.contains(&path) => (Method::GET, None),
            ("POST", path) if WRITE_ROUTES.contains(&path) => (Method::POST, None),
            _ => return Err("invalid"),
        };
        let query = match (key, query) {
            (None, None) => None,
            (Some(key), Some(query)) => Some((key, query_value(key, query)?)),
            _ => return Err("invalid"),
        };
        if method == Method::GET && body.is_some() {
            return Err("invalid");
        }
        match (method.as_str(), path) {
            ("POST", "/motor/config") => {
                let settings = body.and_then(Value::as_object).ok_or("invalid")?;
                if settings.is_empty()
                    || settings.keys().any(|key| !SETTINGS.contains(&key.as_str()))
                {
                    return Err("invalid");
                }
                if let Some(path) = settings.get("llama_server_proprio") {
                    validate_custom_engine(path.as_str().ok_or("invalid")?)?;
                }
            }
            ("POST", "/motor/atualizacoes/aplicar") => {
                if !matches!(
                    body.and_then(|body| body["item"].as_str()),
                    Some("motor" | "catalogo")
                ) {
                    return Err("invalid");
                }
            }
            _ => (),
        }
        let timeout = match path {
            "/motor/hf/buscar"
            | "/motor/hf/repo"
            | "/motor/hf/info"
            | "/motor/hf/baixar"
            | "/motor/atualizacoes/procurar"
            | "/motor/atualizacoes/aplicar"
            | "/motor/modelos/computador" => Some(Duration::from_secs(30)),
            "/motor/audio/teste" => Some(Duration::from_secs(120)),
            _ => None,
        };
        Ok(Self {
            method,
            path,
            query,
            timeout,
        })
    }
}

fn validate_custom_engine(path: &str) -> AppResult<()> {
    if path.is_empty() {
        return Ok(());
    }
    let path = local_file(path)?;
    #[cfg(windows)]
    {
        let extension = path
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or_default();
        let mut magic = [0u8; 2];
        if !extension.eq_ignore_ascii_case("exe")
            || std::fs::File::open(&path)
                .and_then(|mut file| file.read_exact(&mut magic))
                .is_err()
            || &magic != b"MZ"
        {
            return Err("invalid");
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let meta = path.metadata().map_err(|_| "invalid")?;
        if meta.permissions().mode() & 0o111 == 0 {
            return Err("invalid");
        }
    }
    Ok(())
}

fn local_file(path: &str) -> AppResult<PathBuf> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err("invalid");
    }
    #[cfg(windows)]
    if !windows_local_disk(path) {
        return Err("invalid");
    }
    let path = path.canonicalize().map_err(|_| "invalid")?;
    #[cfg(windows)]
    if !windows_local_disk(&path) {
        return Err("invalid");
    }
    if !path.is_file() {
        return Err("invalid");
    }
    Ok(path)
}

#[cfg(windows)]
fn windows_local_disk(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    matches!(path.components().next(), Some(Component::Prefix(prefix))
        if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
}

fn validate_gguf(path: &str) -> AppResult<()> {
    let path = local_file(path)?;
    let mut magic = [0u8; 4];
    std::fs::File::open(path)
        .and_then(|mut file| file.read_exact(&mut magic))
        .map_err(|_| "invalid")?;
    if &magic != b"GGUF" {
        return Err("invalid");
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HuggingFaceInput<'a> {
    token: &'a str,
}

pub fn hugging_face_token(body: Option<&Value>) -> AppResult<&str> {
    let input = HuggingFaceInput::deserialize(body.ok_or("invalid")?).map_err(|_| "invalid")?;
    let token = input.token.trim();
    if token.len() > 4096 || token.chars().any(char::is_control) {
        return Err("invalid");
    }
    Ok(token)
}

fn query_value(key: &str, raw: &str) -> AppResult<String> {
    if raw.contains('#') || raw.len() > 3600 {
        return Err("invalid");
    }
    let url = Url::parse(&format!("http://127.0.0.1/?{raw}")).map_err(|_| "invalid")?;
    let mut pairs = url.query_pairs();
    let (found, value) = pairs.next().ok_or("invalid")?;
    let limit = if key == "id" { 900 } else { 200 };
    if found != key
        || pairs.next().is_some()
        || value.is_empty()
        || value.len() > limit
        || value.trim() != value
        || value.chars().any(char::is_control)
    {
        return Err("invalid");
    }
    if key == "repo"
        && !value.split_once('/').is_some_and(|(owner, repo)| {
            [owner, repo].into_iter().all(|part| {
                !part.is_empty()
                    && !part.starts_with('.')
                    && part
                        .bytes()
                        .all(|ch| ch.is_ascii_alphanumeric() || b"-_.".contains(&ch))
            })
        })
    {
        return Err("invalid");
    }
    Ok(value.into_owned())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Import<'a> {
    caminho: Option<&'a str>,
    referencia: Option<&'a str>,
    modo: Option<&'a str>,
}

enum ImportSource<'a> {
    File(&'a str),
    Ollama(&'a str),
}

fn import_source(body: &Value) -> AppResult<ImportSource<'_>> {
    let input = Import::deserialize(body).map_err(|_| "invalid")?;
    if !matches!(input.modo, None | Some("usar" | "copiar")) {
        return Err("invalid");
    }
    match (input.caminho, input.referencia) {
        (Some(path), None) => Ok(ImportSource::File(path)),
        (None, Some(reference)) => Ok(ImportSource::Ollama(reference)),
        _ => Err("invalid"),
    }
}

fn discovered_ollama(reference: &str, discovered: &Value) -> AppResult<()> {
    let models = discovered["modelos"].as_array().ok_or("engine")?;
    if !models
        .iter()
        .any(|model| model["nome"].as_str() == Some(reference) && model["fonte"] == "ollama")
    {
        return Err("invalid");
    }
    Ok(())
}

pub fn api(
    target: &EngineTarget,
    method: &str,
    path: &str,
    body: Option<&Value>,
) -> AppResult<Value> {
    let route = ApiRoute::parse(method, path, body)?;
    if route.path == "/motor/modelos/importar" {
        match import_source(body.ok_or("invalid")?)? {
            ImportSource::File(path) => validate_gguf(path)?,
            ImportSource::Ollama(reference) => {
                let discovered: Value = target
                    .send(
                        Method::GET,
                        "/motor/modelos/computador",
                        &[],
                        None,
                        Some(Duration::from_secs(30)),
                    )?
                    .error_for_status()
                    .and_then(|response| response.json())
                    .map_err(|_| "engine")?;
                discovered_ollama(reference, &discovered)?;
            }
        }
    }
    let query: Vec<_> = route
        .query
        .iter()
        .map(|(key, value)| (*key, value.as_str()))
        .collect();
    let response = target.send(route.method, route.path, &query, body, route.timeout)?;
    let status = response.status().as_u16();
    let mut body: Value = response.json().map_err(|_| "engine")?;
    if route.path == "/motor/estado" {
        retain_embedded_updates(&mut body);
    }
    Ok(json!({ "status": status, "corpo": body }))
}

fn retain_embedded_updates(status: &mut Value) {
    if let Some(updates) = status.get_mut("atualizacao").and_then(Value::as_object_mut) {
        updates.remove("app");
    }
}

fn allowed_link(raw: &str) -> AppResult<Url> {
    let url = Url::parse(raw).map_err(|_| "invalid")?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !matches!(
            url.host_str(),
            Some("huggingface.co" | "github.com" | "ai.google.dev" | "extensions.gnome.org")
        )
    {
        return Err("invalid");
    }
    Ok(url)
}

pub fn open_link(raw: &str) -> AppResult<()> {
    let url = allowed_link(raw)?;
    tauri_plugin_opener::open_url(url.as_str(), None::<&str>).map_err(|_| "service")
}

fn folder_path(home: &Path, which: Folder) -> AppResult<PathBuf> {
    let home = home.canonicalize().map_err(|_| "engine")?;
    let name = match which {
        Folder::Modelos => "modelos",
        Folder::Registros => "registros",
    };
    let path = home.join("dados").join(name);
    let resolved = path.canonicalize().map_err(|_| "engine")?;
    if resolved != path || !resolved.is_dir() {
        return Err("invalid");
    }
    Ok(resolved)
}

pub fn open_folder(home: &Path, which: Folder) -> AppResult<()> {
    tauri_plugin_opener::open_path(folder_path(home, which)?, None::<&str>).map_err(|_| "service")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_forwards_exact_methods_and_upstream_paths() {
        assert!(ApiRoute::parse("GET", "/motor/estado", None).is_ok());
        assert!(ApiRoute::parse("POST", "/motor/modelos/carregar", None).is_ok());
        for path in [
            "/motor/estado?more=true",
            "/motor/estado#other",
            "//localhost/motor/estado",
            "/motor/modelos/../estado",
            "/motor/%65stado",
            "/other",
        ] {
            assert!(ApiRoute::parse("GET", path, None).is_err(), "{path}");
        }
        assert!(ApiRoute::parse("POST", "/motor/estado", None).is_err());
        assert!(ApiRoute::parse("GET", "/motor/estado", Some(&json!({}))).is_err());
        assert!(
            ApiRoute::parse("POST", "/motor/hf/conta", Some(&json!({"token":"test"}))).is_err()
        );
    }

    #[test]
    fn query_is_parsed_once_and_contains_only_the_expected_parameter() {
        let route = ApiRoute::parse("GET", "/motor/hf/repo?repo=Qwen%2Fmodel", None).unwrap();
        assert_eq!(route.query, Some(("repo", "Qwen/model".to_owned())));
        let term = ApiRoute::parse("GET", "/motor/hf/buscar?q=small%20model", None).unwrap();
        assert_eq!(term.query, Some(("q", "small model".to_owned())));
        for path in [
            "/motor/hf/repo?repo=Qwen%2Fmodel&repo=other%2Fmodel",
            "/motor/hf/repo?repo=Qwen%2F..",
            "/motor/hf/repo?q=Qwen%2Fmodel",
            "/motor/hf/buscar?q=first#ignored",
            "/motor/modelos/memoria?id=%0a",
        ] {
            assert!(ApiRoute::parse("GET", path, None).is_err(), "{path}");
        }
    }

    #[test]
    fn settings_and_updates_stay_within_the_embedded_engine() {
        let accepted =
            json!({"contexto_automatico": false, "contexto_preferido": 8192, "cache_kv": "q8_0"});
        assert!(ApiRoute::parse("POST", "/motor/config", Some(&accepted)).is_ok());
        for key in ["porta", "abrir_com_computador", "botoes_janela"] {
            let payload = json!({(key): "setting"});
            assert!(
                ApiRoute::parse("POST", "/motor/config", Some(&payload)).is_err(),
                "{key}"
            );
        }
        for item in ["motor", "catalogo"] {
            let payload = json!({"item": item});
            assert!(ApiRoute::parse("POST", "/motor/atualizacoes/aplicar", Some(&payload)).is_ok());
        }
        let standalone = json!({"item": "app"});
        assert!(ApiRoute::parse("POST", "/motor/atualizacoes/aplicar", Some(&standalone)).is_err());
    }

    #[test]
    fn custom_engine_requires_an_absolute_local_executable_or_explicit_removal() {
        assert!(validate_custom_engine("").is_ok());
        assert!(validate_custom_engine("llama-server").is_err());
        let current = std::env::current_exe().unwrap();
        assert!(validate_custom_engine(current.to_str().unwrap()).is_ok());
        let directory = tempfile::TempDir::new().unwrap();
        assert!(validate_custom_engine(directory.path().to_str().unwrap()).is_err());
        let missing = directory.path().join("missing.exe");
        assert!(validate_custom_engine(missing.to_str().unwrap()).is_err());
    }

    #[test]
    fn only_the_host_can_restore_a_hugging_face_token() {
        let input = json!({"token":"  test  "});
        assert_eq!(hugging_face_token(Some(&input)), Ok("test"));
        let input = json!({"token":""});
        assert_eq!(hugging_face_token(Some(&input)), Ok(""));
        let input = json!({"token":"test","restaurar":true});
        assert!(hugging_face_token(Some(&input)).is_err());
    }

    #[test]
    fn ollama_import_requires_an_entry_discovered_by_ignis() {
        let inventory = json!({"modelos": [
            {"fonte": "ollama", "nome": "qwen3:0.6b", "caminho": "models/blob"},
            {"fonte": "ignis", "nome": "Qwen GGUF", "caminho": "models/qwen.gguf"},
        ]});
        let body = json!({"referencia": "qwen3:0.6b", "modo": "copiar"});
        assert!(matches!(
            import_source(&body),
            Ok(ImportSource::Ollama("qwen3:0.6b"))
        ));
        assert!(discovered_ollama("qwen3:0.6b", &inventory).is_ok());
        assert!(discovered_ollama("Qwen GGUF", &inventory).is_err());
        assert!(
            import_source(&json!({"caminho": "models/qwen.gguf", "referencia": "qwen3:0.6b"}))
                .is_err()
        );
    }

    #[test]
    fn manual_model_import_requires_a_real_local_gguf_path() {
        let home = tempfile::TempDir::new().unwrap();
        let model = home.path().join("My model.gguf");
        let impostor = home.path().join("not-a-model.gguf");
        std::fs::write(&model, b"GGUF\x03\x00\x00\x00").unwrap();
        std::fs::write(&impostor, b"test").unwrap();
        assert!(validate_gguf(model.to_str().unwrap()).is_ok());
        assert!(validate_gguf(model.canonicalize().unwrap().to_str().unwrap()).is_ok());
        assert!(validate_gguf(impostor.to_str().unwrap()).is_err());
        assert!(validate_gguf("relative/model.gguf").is_err());
        #[cfg(windows)]
        for path in [
            r"\\server\share\model.gguf",
            r"\\.\C:\file.gguf",
            r"\\?\UNC\server\share\file.gguf",
        ] {
            assert!(!windows_local_disk(Path::new(path)), "{path}");
        }
    }

    #[test]
    fn only_engine_and_catalog_updates_reach_embedded_status() {
        let mut status = json!({
            "atualizacao": { "app": {"versao": "standalone"}, "motor": true, "catalogo": true }
        });
        retain_embedded_updates(&mut status);
        assert_eq!(
            status,
            json!({"atualizacao": {"motor": true, "catalogo": true}})
        );
    }

    #[test]
    fn opener_accepts_only_the_upstream_hosts_and_fixed_engine_folders() {
        assert!(allowed_link("https://huggingface.co/Qwen/model").is_ok());
        assert!(allowed_link("https://github.com/kaikydev1-jpg/Ignis").is_ok());
        for url in [
            "http://github.com/kaikydev1-jpg/Ignis",
            "https://github.com.example.net/Ignis",
            "https://example.net@github.com/Ignis",
            "https://github.com:444/Ignis",
            "file:///tmp/test",
        ] {
            assert!(allowed_link(url).is_err(), "{url}");
        }
        let home = tempfile::TempDir::new().unwrap();
        let path = home.path().join("dados").join("modelos");
        std::fs::create_dir_all(&path).unwrap();
        assert_eq!(
            folder_path(home.path(), Folder::Modelos).unwrap(),
            path.canonicalize().unwrap()
        );
        assert!(folder_path(home.path(), Folder::Registros).is_err());
        assert!(
            serde_json::from_value::<Input>(
                json!({"operation":"openFolder", "which":"../modelos"})
            )
            .is_err()
        );
    }
}
