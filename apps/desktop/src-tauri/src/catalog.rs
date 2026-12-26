use reqwest::{Method, Url};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    AppResult,
    desktop::Desktop,
    engine::{EngineTarget, named, without_nulls},
};

const MEDIA_MODELS: [(&str, &str, &str); 4] = [
    ("voz", "omnivoice", "speech"),
    ("voz-comercial", "chatterbox", "speech"),
    ("transcricao", "whisper-1", "transcription"),
    ("imagem", "z-image-turbo", "image"),
];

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

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum ModelAction {
    Load,
    Benchmark,
    Cancel,
}

#[derive(Deserialize)]
pub struct CatalogAction {
    id: String,
    action: ModelAction,
}

pub fn model_action(target: &EngineTarget, input: CatalogAction) -> AppResult<()> {
    if input.id.is_empty() || input.id.len() > 900 {
        return Err("invalid");
    }
    let (path, body) = match input.action {
        ModelAction::Load => ("/motor/carregar", json!({ "modelo": input.id })),
        ModelAction::Benchmark => ("/motor/testar", json!({ "modelo": input.id })),
        ModelAction::Cancel => ("/motor/tarefas/cancelar", json!({ "id": input.id })),
    };
    target
        .request(Method::POST, path, &[], Some(&body))
        .map(|_| ())
}

const HIGH_CONTEXT: u64 = 98_304;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SplitInput {
    id: String,
    enabled: bool,
    high_context: bool,
}

/// Experts split between GPU and RAM. The engine keeps the choice per model and applies it on load.
pub fn split_model(target: &EngineTarget, input: SplitInput) -> AppResult<()> {
    if input.id.is_empty() || input.id.len() > 900 {
        return Err("invalid");
    }
    let context = (input.enabled && input.high_context).then_some(HIGH_CONTEXT);
    let body = json!({ "id": input.id, "dividir": input.enabled, "contexto": context });
    target
        .request(Method::POST, "/motor/modelos/opcoes", &[], Some(&body))
        .map(|_| ())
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
            let mut rows: Vec<_> = models["catalogo"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|model| format_model(model, "catalog", search))
                .collect();
            for row in &mut rows {
                if let Some(installed) = array(&models["instalados"], &[])
                    .find(|installed| installed["id"] == row["id"] && installed["existe"] != false)
                {
                    apply_installed(row, installed);
                }
            }
            rows.extend(media_models(desktop, "catalog", search, &models));
            Ok(rows)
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
                    if model["existe"] == false {
                        return None;
                    }
                    let mut row = format_model(model, "local", search)?;
                    apply_installed(&mut row, model);
                    Some(row)
                })
                .collect();
            models.extend(media_models(desktop, "local", search, &status));
            models.extend(found["modelos"].as_array().into_iter().flatten().filter_map(|model| {
                let path = model["caminho"].as_str()?;
                let name = model["nome"].as_str()?;
                matches_search(name, name, search).then(|| json!({"id": path, "name": name, "source": "local", "installed": false, "sizeBytes": model["tamanho"]}))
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
                    "license": record["licenca"], "commercialUse": commercial(record), "downloads": record["downloads"], "termsUrl": format!("https://huggingface.co/{repo}")})))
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
        Source::Catalog if input.detail.as_deref() == Some("ignis-media") => {
            let (family, _, _) = MEDIA_MODELS
                .iter()
                .find(|(_, id, _)| *id == input.id)
                .ok_or("invalid")?;
            desktop.ignis_request(
                Method::POST,
                "/motor/audio/preparar",
                &[],
                Some(&json!({"familias": [family]})),
            )?
        }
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
            array(&payload, &["arquivos", "modelos", "variantes", "versoes"])
                .find(|record| named(record, &["arquivo", "nome", "file"]) == Some(file))
                .ok_or("invalid")?;
            let body =
                json!({"repo": repo, "arquivo": file, "mmproj": vision_file(&payload)["nome"]});
            desktop.ignis_request(Method::POST, "/motor/hf/baixar", &[], Some(&body))?
        }
    };
    Ok(())
}

/// The file that lets every model of a Hugging Face repository read images or audio (null without one).
/// Ignis lists it for the repository, not for each model file.
fn vision_file(repo: &Value) -> &Value {
    &repo["mmproj"][0]
}

fn hf_files(desktop: &Desktop, repo: &str) -> AppResult<Vec<Value>> {
    let payload = desktop.ignis_request(Method::GET, "/motor/hf/repo", &[("repo", repo)], None)?;
    let models = desktop.ignis_request(Method::GET, "/motor/modelos", &[], None)?;
    Ok(hf_rows(&payload, repo, &models))
}

fn hf_rows(payload: &Value, repo: &str, models: &Value) -> Vec<Value> {
    let vision = vision_file(payload);
    array(payload, &["arquivos", "modelos", "variantes", "versoes"]).filter_map(|record| {
        let file = named(record, &["arquivo", "nome", "file"])?;
        // The download brings the vision file along.
        let size = record["tamanho"].as_u64().map(|size| size + vision["tamanho"].as_u64().unwrap_or(0));
        let task = array(&models["tarefas"], &[]).find(|task| task["id"] == format!("hf:{repo}/{file}"));
        let mut row = without_nulls(json!({"id": repo, "detail": file, "name": file, "source": "hf", "installed": false,
            "modality": vision.is_object().then_some("vision"), "license": payload["licenca"], "commercialUse": commercial(payload),
            "sizeBytes": size, "fit": fit(record), "vramMb": record["memoria_placa_mb"], "termsUrl": format!("https://huggingface.co/{repo}"),
            "download": task.and_then(download), "downloading": task.is_some_and(|task| task["estado"] == "andamento")}));
        // Ignis names an installed file after its repository, without folders or extension.
        let id = format!("hf/{repo}/{}", file.rsplit('/').next()?.trim_end_matches(".gguf"));
        if let Some(installed) = array(&models["instalados"], &[])
            .find(|model| model["id"] == id && model["existe"] != false)
        {
            apply_installed(&mut row, installed);
            row["id"] = json!(id);
            row["format"] = json!("GGUF");
        }
        Some(row)
    }).collect()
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
        "format": "GGUF", "quantization": model["quantizacao"],
        "modality": model_modality(model),
        "sizeBytes": model["tamanho"], "fit": fit(model), "vramMb": model["memoria_placa_mb"],
        "download": download(&model["tarefa"]),
        "downloading": model["tarefa"]["estado"] == "andamento",
    })))
}

fn fit(model: &Value) -> Option<&'static str> {
    if model["pede_dividir"] == true {
        return Some("split");
    }
    match model["encaixe"].as_str()? {
        "placa" => Some("gpu"),
        "dividido" => Some("partial"),
        "processador" => Some("cpu"),
        "nao-cabe" => Some("none"),
        _ => None,
    }
}

fn model_modality(model: &Value) -> &'static str {
    if model["embeddings"] == true || model["tipo"] == "embeddings" {
        "embeddings"
    } else if model["visao"] == true || model["mmproj"].is_object() {
        "vision"
    } else {
        "text"
    }
}

fn apply_installed(row: &mut Value, model: &Value) {
    row["installed"] = json!(true);
    row["loaded"] = json!(model["carregado"] == true);
    row["modality"] = json!(model_modality(model));
    if let Some(ram) = model["especialistas_mb"].as_u64().filter(|mb| *mb > 0) {
        let context = model["opcoes"]["contexto"].as_u64().unwrap_or(0);
        row["split"] = json!({
            "enabled": model["opcoes"]["dividir"] == true,
            "highContext": context >= HIGH_CONTEXT,
            "highContextAvailable": model["contexto_max"].as_u64().unwrap_or(0) >= HIGH_CONTEXT,
            "ramMb": ram,
        });
    }
    if let Some(best) = array(&model["velocidades"], &[]).next() {
        row["benchmark"] = json!({"engine": best["nome"], "tokensPerSecond": best["geracao_tps"]});
    }
}

fn download(task: &Value) -> Option<Value> {
    (task["estado"] == "andamento").then(|| {
        without_nulls(json!({
            "id": task["id"], "bytes": task["baixado"], "total": task["total"],
        }))
    })
}

fn media_models(desktop: &Desktop, source: &str, search: &str, models: &Value) -> Vec<Value> {
    let Ok(audio) = desktop.ignis_request(Method::GET, "/motor/audio", &[], None) else {
        return Vec::new();
    };
    MEDIA_MODELS
        .iter()
        .filter_map(|&(family, id, modality)| {
            let group = &audio[family];
            let installed = group["preparado"] == true;
            if !installed && source == "local" {
                return None;
            }
            let model = if installed {
                &group["modelo_em_uso"]
            } else {
                &group["modelo"]
            };
            let name = model["nome"].as_str()?;
            if !matches_search(id, name, search) {
                return None;
            }
            let tasks: Vec<_> = array(&group["motores"], &[])
                .filter_map(|engine| engine["id"].as_str().map(|id| format!("audio:motor:{id}")))
                .chain(model["id"].as_str().map(|id| format!("audio:modelo:{id}")))
                .collect();
            let task = array(&models["tarefas"], &[]).find(|task| {
                task["estado"] == "andamento"
                    && task["id"]
                        .as_str()
                        .is_some_and(|id| tasks.iter().any(|key| key == id))
            });
            Some(without_nulls(json!({
                "id": id, "name": name, "source": source, "detail": "ignis-media",
                "installed": installed, "modality": modality, "license": model["licenca"],
                "commercialUse": commercial(model), "downloading": task.is_some(),
                "download": task.and_then(download),
            })))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{apply_installed, fit, format_model, hf_rows, json, vision_file};

    #[test]
    fn curated_embedding_keeps_its_modality_after_installation() {
        let catalog = json!({
            "id": "qwen3-embedding-0.6b",
            "nome": "Qwen3 Embedding 0.6B",
            "tipo": "embeddings",
            "tamanho": 639_150_592_u64,
            "encaixe": "placa",
            "memoria_placa_mb": 910,
        });
        let mut row = format_model(&catalog, "catalog", "").expect("catalog model");
        assert_eq!(row["modality"], "embeddings");
        assert_eq!(row["installed"], false);
        assert_eq!(row["sizeBytes"], 639_150_592_u64);
        assert_eq!(row["fit"], "gpu");
        assert_eq!(row["vramMb"], 910);

        apply_installed(&mut row, &json!({ "embeddings": true, "carregado": true }));
        assert_eq!(row["modality"], "embeddings");
        assert_eq!(row["installed"], true);
        assert_eq!(row["loaded"], true);
        assert!(row.get("split").is_none());
    }

    #[test]
    fn hugging_face_models_come_with_the_vision_file_of_their_repository() {
        let mut repo = json!({
            "arquivos": [{ "nome": "Q4/m.gguf", "tamanho": 100 }],
            "mmproj": [{ "nome": "mmproj-F16.gguf", "tamanho": 7 }],
        });
        assert_eq!(vision_file(&repo)["nome"], "mmproj-F16.gguf");
        let rows = hf_rows(&repo, "a/b", &json!({}));
        assert_eq!(
            (&rows[0]["modality"], &rows[0]["sizeBytes"]),
            (&json!("vision"), &json!(107))
        );
        repo["mmproj"] = json!([]);
        assert!(vision_file(&repo)["nome"].is_null());
        let rows = hf_rows(&repo, "a/b", &json!({}));
        assert!(rows[0].get("modality").is_none());
        assert_eq!(rows[0]["sizeBytes"], 100);
    }

    #[test]
    fn hugging_face_files_show_their_download_and_then_the_installed_model() {
        let repo = json!({ "arquivos": [{ "nome": "Q4/m.gguf" }, { "nome": "Q8/n.gguf" }] });
        let rows = hf_rows(
            &repo,
            "a/b",
            &json!({
                "instalados": [{ "id": "hf/a/b/m", "carregado": true }],
                "tarefas": [
                    { "id": "hf:a/b/Q4/m.gguf", "estado": "concluida" },
                    { "id": "hf:a/b/Q8/n.gguf", "estado": "andamento", "baixado": 3, "total": 9 },
                ],
            }),
        );
        assert_eq!(rows[0]["id"], "hf/a/b/m");
        assert_eq!(
            (&rows[0]["installed"], &rows[0]["loaded"]),
            (&json!(true), &json!(true))
        );
        assert_eq!(rows[0]["downloading"], false);
        assert_eq!(
            (&rows[1]["id"], &rows[1]["installed"]),
            (&json!("a/b"), &json!(false))
        );
        assert_eq!(rows[1]["downloading"], true);
        assert_eq!(rows[1]["download"]["bytes"], 3);
    }

    #[test]
    fn expert_model_reports_its_split_mode() {
        let mut row = json!({});
        apply_installed(
            &mut row,
            &json!({ "especialistas_mb": 16_022, "contexto_max": 1_048_576, "opcoes": { "dividir": true, "contexto": 98_304 } }),
        );
        assert_eq!(
            row["split"],
            json!({ "enabled": true, "highContext": true, "highContextAvailable": true, "ramMb": 16_022 })
        );
        assert_eq!(
            fit(&json!({ "encaixe": "nao-cabe", "pede_dividir": true })),
            Some("split")
        );
    }
}
