//! Desktop Tauri command adapters for Data Panel and Alpha List.
//! Core DTOs, filters, RA aggregation, correlation enrichment, and queries live in
//! `quantnight_task_core::data_panel`.

use std::{collections::HashMap, sync::Arc};
use tauri::{command, State};

use crate::config::{run_python_command, AppConfig};
use crate::mongo_manager::MongoClients;

pub use quantnight_task_core::data_panel::*;

#[command]
pub async fn get_datafields(
    params: DatafieldQuery,
    clients: State<'_, Arc<MongoClients>>,
    config: State<'_, AppConfig>,
) -> Result<PagedResult<Datafield>, String> {
    query_datafields(&clients.local, &config, &params).await
}

#[command]
pub async fn get_datasets(
    params: DatasetQuery,
    clients: State<'_, Arc<MongoClients>>,
    config: State<'_, AppConfig>,
) -> Result<PagedResult<Dataset>, String> {
    query_datasets(&clients.local, &config, &params).await
}

#[command]
pub async fn get_alpha_count(
    params: AlphaQuery,
    clients: State<'_, Arc<MongoClients>>,
    config: State<'_, AppConfig>,
) -> Result<u64, String> {
    query_alpha_count(&clients.local, &config, &params).await
}

#[command]
pub async fn get_alpha_results(
    params: AlphaQuery,
    clients: State<'_, Arc<MongoClients>>,
    config: State<'_, AppConfig>,
) -> Result<PagedResult<AlphaResult>, String> {
    query_alpha_results(&clients.local, &config, &params).await
}

#[command]
pub async fn get_pnl_by_id(
    query: PnlQuery,
    clients: State<'_, Arc<MongoClients>>,
    config: State<'_, AppConfig>,
) -> Result<PnlResponse, String> {
    query_pnl_by_id(&clients.local, &config, &query).await
}

#[command]
pub async fn compute_correlation(
    alpha_ids: Vec<String>,
    config: State<'_, AppConfig>,
) -> Result<HashMap<String, CorrResult>, String> {
    let alpha_str = alpha_ids.join(",");
    let mut replacements = HashMap::new();
    replacements.insert("{alpha_ids}", alpha_str.as_str());

    let stdout = run_python_command(&config, "alpha_correlation", &replacements).await?;

    serde_json::from_str(&stdout).map_err(|e| format!("解析 JSON 失败: {}", e))
}

#[command]
pub async fn get_submission_stats(
    collection: Option<String>,
    query: Option<String>,
    clients: State<'_, Arc<MongoClients>>,
    config: State<'_, AppConfig>,
) -> Result<Vec<mongodb::bson::Document>, String> {
    query_submission_stats(&clients.local, &config, collection, query).await
}

#[command]
pub async fn search_alpha_in_all_collections(
    query: SearchAlphaInAllCollectionsQuery,
    clients: State<'_, Arc<MongoClients>>,
    config: State<'_, AppConfig>,
) -> Result<AlphaLookupResult, String> {
    query_alpha_in_all_collections(&clients.local, &config, &query).await
}

#[cfg(test)]
mod alpha_ipc_tests {
    use serde_json::{json, Value};

    fn request(command: &str, body: Value) -> tauri::webview::InvokeRequest {
        tauri::webview::InvokeRequest {
            cmd: command.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: if cfg!(any(windows, target_os = "android")) {
                "http://tauri.localhost"
            } else {
                "tauri://localhost"
            }
            .parse()
            .unwrap(),
            body: tauri::ipc::InvokeBody::Json(body),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_string(),
        }
    }

    #[test]
    fn detail_handler_decodes_single_and_batch_arguments() {
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![
                crate::datas::search_alpha_in_all_collections
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        for query in [
            json!({"id": "test"}),
            json!({"ids": ["test"], "collection": "alpha_results"}),
        ] {
            let response = tauri::test::get_ipc_response(
                &webview,
                request("search_alpha_in_all_collections", json!({"query": query})),
            );
            let Err(error) = response else {
                panic!("must not query without managed clients")
            };
            assert!(
                error
                    .as_str()
                    .unwrap_or_default()
                    .contains("state not managed for field `clients`"),
                "{error}"
            );
        }
    }

    #[test]
    #[ignore = "read-only local MongoDB smoke; requires explicit QUANTNIGHT_DETAIL_CONFIG and QUANTNIGHT_DETAIL_ID"]
    fn live_alpha_detail_commands() {
        use quantnight_task_core::task_control::TaskControl;
        use std::{env, path::PathBuf};

        // Use the same effective configuration and data pool as the desktop,
        // without launching a GUI, contacting the task host, or writing data.
        let path =
            PathBuf::from(env::var_os("QUANTNIGHT_DETAIL_CONFIG").expect("explicit AppConfig"));
        let id = env::var("QUANTNIGHT_DETAIL_ID").expect("explicit existing Alpha ID with PnL");
        let config = crate::config::load_config(&path).expect("load explicit AppConfig");
        let (config, clients) =
            tauri::async_runtime::block_on(TaskControl::bootstrap_gui_data(config))
                .expect("bootstrap original desktop data pool");
        let app = tauri::test::mock_builder()
            .manage(config)
            .manage(clients)
            .invoke_handler(tauri::generate_handler![
                crate::datas::get_alpha_results,
                crate::datas::get_alpha_count,
                crate::datas::search_alpha_in_all_collections,
                crate::datas::get_pnl_by_id,
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let invoke = |command, body| -> Value {
            tauri::test::get_ipc_response(&webview, request(command, body))
                .unwrap_or_else(|error| panic!("{command}: {error}"))
                .deserialize()
                .unwrap()
        };
        let params = json!({"collection": "alpha_results", "id": id, "page_size": 1, "include_total": false});
        let listed = invoke("get_alpha_results", json!({"params": params}));
        assert_eq!(listed["total"], 0);
        assert_eq!(invoke("get_alpha_count", json!({"params": params})), 1);
        let single = invoke(
            "search_alpha_in_all_collections",
            json!({"query": {"id": id, "collection": "alpha_pnls"}}),
        );
        let batch = invoke(
            "search_alpha_in_all_collections",
            json!({"query": {"ids": [id], "collection": "alpha_pnls"}}),
        );
        assert_eq!(single["id"], id);
        assert_eq!(batch, json!([single]));
        assert_eq!(single["collection"], "alpha_results");
        assert_ne!(single["region"], "Unknown");
        for field in ["region", "code", "sharpe", "fitness"] {
            assert!(!single[field].is_null(), "missing {field}");
            assert_eq!(single[field], listed["data"][0][field]);
        }
        let pnl = invoke(
            "get_pnl_by_id",
            json!({"query": {"id": id, "collection": single["collection"]}}),
        );
        assert!(!pnl["pnl_series"].as_array().unwrap().is_empty());
    }
}
