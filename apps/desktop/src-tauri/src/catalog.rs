use reqwest::{Method, Url};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    AppResult,
    desktop::Desktop,
    engine::{named, without_nulls},
};

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Catalog,
    Hf,
    Local,
}

#[derive(Deserialize)]
pub struct CatalogQuery {
    pub source: Source,
    pub search: String,
}

#[derive(Deserialize)]
pub struct CatalogInstall {
    pub source: Source,
    pub id: String,
    pub detail: Option<String>,
}

pub fn list(desktop: &Desktop, input: CatalogQuery) -> AppResult<Vec<Value>> {
    let search = input.search.trim();
    if search.len() > 200 {
        return Err("invalid");
    }
    if cfg!(target_os = "macos") {
        return match input.source {
            Source::Local => {
                let models = desktop.ollama_models()?;
                Ok(models["models"].as_array().into_iter().flatten().filter_map(|model| {
                    let name = model["name"].as_str()?;
                    matches_search(name, name, search).then(|| json!({"id": name, "name": name, "source": "local", "installed": true}))
                }).collect())
            }
            _ => Ok(Vec::new()),
        };
    }
    match input.source {
        Source::Catalog => {
            let models = desktop.ignis_request(Method::GET, "/motor/modelos", &[], None)?;
            Ok(models["catalogo"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|model| format_model(model, "catalog", search))
                .collect())
        }
        Source::Local => {
            let status = desktop.ignis_request(Method::GET, "/motor/modelos", &[], None)?;
            let found =
                desktop.ignis_request(Method::GET, "/motor/modelos/computador", &[], None)?;
            let mut models: Vec<Value> = status["instalados"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|model| {
                    let mut row = format_model(model, "local", search)?;
                    row["installed"] = json!(true);
                    Some(row)
                })
                .collect();
            models.extend(found["modelos"].as_array().into_iter().flatten().filter_map(|model| {
                let path = model["caminho"].as_str()?;
                let name = model["nome"].as_str()?;
                matches_search(name, name, search).then(|| json!({"id": path, "name": name, "source": "local", "installed": false}))
            }));
            Ok(models)
        }
        Source::Hf if search.len() >= 2 => {
            if let Some(repo) = repo_id(search) {
                return hf_files(desktop, &repo);
            }
            let payload =
                desktop.ignis_request(Method::GET, "/motor/hf/buscar", &[("q", search)], None)?;
            Ok(array(&payload, &["modelos", "resultados", "repos"]).filter_map(|record| {
                let repo = record["repo"].as_str()?;
                Some(without_nulls(json!({"id": repo, "name": repo, "source": "hf", "installed": false,
                    "license": record["licenca"], "commercialUse": commercial(record), "termsUrl": format!("https://huggingface.co/{repo}")})))
            }).collect())
        }
        Source::Hf => Ok(Vec::new()),
    }
}

pub fn install(desktop: &Desktop, input: CatalogInstall) -> AppResult<()> {
    if input.id.is_empty() || input.id.len() > 900 || cfg!(target_os = "macos") {
        return Err("invalid");
    }
    match input.source {
        Source::Catalog => desktop.ignis_request(
            Method::POST,
            "/motor/modelos/baixar",
            &[],
            Some(&json!({"id": input.id})),
        )?,
        Source::Local => {
            let found =
                desktop.ignis_request(Method::GET, "/motor/modelos/computador", &[], None)?;
            if !found["modelos"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|model| model["caminho"] == input.id)
            {
                return Err("invalid");
            }
            desktop.ignis_request(
                Method::POST,
                "/motor/modelos/importar",
                &[],
                Some(&json!({"caminho": input.id, "modo": "usar"})),
            )?
        }
        Source::Hf => {
            let repo = repo_id(&input.id).ok_or("invalid")?;
            let file = input.detail.as_deref().ok_or("invalid")?;
            let payload =
                desktop.ignis_request(Method::GET, "/motor/hf/repo", &[("repo", &repo)], None)?;
            let model = array(&payload, &["arquivos", "modelos", "variantes", "versoes"])
                .find(|record| named(record, &["arquivo", "nome", "file"]) == Some(file))
                .ok_or("invalid")?;
            let body = json!({"repo": repo, "arquivo": file, "mmproj": model["mmproj"]});
            desktop.ignis_request(Method::POST, "/motor/hf/baixar", &[], Some(&body))?
        }
    };
    Ok(())
}

fn hf_files(desktop: &Desktop, repo: &str) -> AppResult<Vec<Value>> {
    let payload = desktop.ignis_request(Method::GET, "/motor/hf/repo", &[("repo", repo)], None)?;
    Ok(array(&payload, &["arquivos", "modelos", "variantes", "versoes"]).filter_map(|record| {
        let file = named(record, &["arquivo", "nome", "file"])?;
        Some(without_nulls(json!({"id": repo, "detail": file, "name": file, "source": "hf", "installed": false,
            "license": payload["licenca"], "commercialUse": commercial(&payload), "termsUrl": format!("https://huggingface.co/{repo}")})))
    }).collect())
}

fn repo_id(search: &str) -> Option<String> {
    let repo = if search.contains("://") {
        let url = Url::parse(search).ok()?;
        if url.scheme() != "https" || url.host_str()? != "huggingface.co" {
            return None;
        }
        url.path().trim_matches('/').to_owned()
    } else {
        search.to_owned()
    };
    let pieces: Vec<&str> = repo.split('/').collect();
    (pieces.len() == 2
        && pieces.iter().all(|part| {
            !part.is_empty()
                && !part.starts_with('.')
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
        }))
    .then_some(repo)
}

fn array<'a>(value: &'a Value, names: &[&str]) -> impl Iterator<Item = &'a Value> {
    value
        .as_array()
        .or_else(|| names.iter().find_map(|name| value[name].as_array()))
        .into_iter()
        .flatten()
}

fn matches_search(id: &str, name: &str, search: &str) -> bool {
    let search = search.to_lowercase();
    id.to_lowercase().contains(&search) || name.to_lowercase().contains(&search)
}

fn commercial(model: &Value) -> Option<bool> {
    match model["uso_comercial"].as_str() {
        Some("sim" | "condicional") => Some(true),
        Some("nao") => Some(false),
        _ => model["uso_comercial"].as_bool(),
    }
}

fn format_model(model: &Value, source: &str, search: &str) -> Option<Value> {
    let id = model["id"].as_str()?;
    let name = model["nome"].as_str().unwrap_or(id);
    matches_search(id, name, search).then(|| without_nulls(json!({
        "id": id, "name": name, "source": source, "installed": model["instalado"].as_bool().unwrap_or(false),
        "license": model["licenca"], "commercialUse": commercial(model), "termsUrl": model["licenca_url"],
        "downloading": model["tarefa"].is_object(),
    })))
}
