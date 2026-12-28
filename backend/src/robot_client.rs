use std::path::Path;
use std::time::Duration;

use reqwest::multipart::{Form, Part};
use reqwest::Client;
use serde_json::{json, Value};

#[derive(Clone)]
pub struct RobotClient {
    http: Client,
    base_url: String,
    opentrons_version: String,
}

impl RobotClient {
    pub fn new(base_url: String, opentrons_version: String) -> Self {
        let http = Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .expect("failed to build reqwest client");
        Self {
            http,
            base_url,
            opentrons_version,
        }
    }

    pub async fn health(&self) -> Result<Value, String> {
        let url = format!("{}/health", self.base_url);
        let resp = self
            .http
            .get(&url)
            .timeout(Duration::from_secs(3))
            .header("Opentrons-Version", &self.opentrons_version)
            .send()
            .await
            .map_err(|e| format!("robot health request failed: {}", e))?;

        if !resp.status().is_success() {
            return Err(format!("robot health status {}", resp.status()));
        }
        resp.json::<Value>()
            .await
            .map_err(|e| format!("robot health json error: {}", e))
    }

    /// Uploads a protocol (.py) and optional custom labware (.json) files to POST /protocols,
    /// then waits for asynchronous analysis completion.
    pub async fn upload_protocol_and_labware(
        &self,
        protocol_filename: &str,
        protocol_bytes: Vec<u8>,
        labware_dir: &str,
    ) -> Result<String, String> {
        let mut form = Form::new().part(
            "files",
            Part::bytes(protocol_bytes).file_name(protocol_filename.to_string()),
        );

        // Attach any custom labware JSON files found in labware_dir
        let lw_path = Path::new(labware_dir);
        if lw_path.is_dir() {
            if let Ok(entries) = std::fs::read_dir(lw_path) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.extension().and_then(|s| s.to_str()) == Some("json") {
                        if let (Some(fname), Ok(bytes)) =
                            (path.file_name().and_then(|s| s.to_str()), std::fs::read(&path))
                        {
                            form = form.part(
                                "files",
                                Part::bytes(bytes).file_name(fname.to_string()),
                            );
                        }
                    }
                }
            }
        }

        let url = format!("{}/protocols", self.base_url);
        let resp = self
            .http
            .post(&url)
            .timeout(Duration::from_secs(60))
            .header("Opentrons-Version", &self.opentrons_version)
            .multipart(form)
            .send()
            .await
            .map_err(|e| format!("POST /protocols failed: {}", e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("POST /protocols returned {}: {}", status, text));
        }

        let body: Value = resp
            .json()
            .await
            .map_err(|e| format!("POST /protocols invalid json: {}", e))?;

        let protocol_id = body["data"]["id"]
            .as_str()
            .ok_or_else(|| "missing protocol id in response".to_string())?
            .to_string();

        self.wait_for_protocol_analysis(&protocol_id).await?;
        Ok(protocol_id)
    }

    async fn wait_for_protocol_analysis(&self, protocol_id: &str) -> Result<(), String> {
        let url = format!("{}/protocols/{}/analyses", self.base_url, protocol_id);
        for _ in 0..90 {
            let resp = self
                .http
                .get(&url)
                .header("Opentrons-Version", &self.opentrons_version)
                .send()
                .await
                .map_err(|e| format!("GET analyses failed: {}", e))?;

            if resp.status().is_success() {
                let body: Value = resp
                    .json()
                    .await
                    .map_err(|e| format!("analyses json error: {}", e))?;
                if let Some(arr) = body["data"].as_array() {
                    if let Some(latest) = arr.last() {
                        let status = latest["status"].as_str().unwrap_or("pending");
                        if status == "completed" {
                            let result = latest["result"].as_str().unwrap_or("ok");
                            if result == "not-ok" || result == "error" {
                                return Err(format!(
                                    "protocol analysis failed: {}",
                                    latest["errors"]
                                ));
                            }
                            return Ok(());
                        }
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        Err("timed out waiting for protocol analysis (45s)".to_string())
    }

    pub async fn upload_data_file(&self, filename: &str, csv_bytes: Vec<u8>) -> Result<String, String> {
        let form = Form::new().part(
            "file",
            Part::bytes(csv_bytes).file_name(filename.to_string()),
        );
        let url = format!("{}/dataFiles", self.base_url);
        let resp = self
            .http
            .post(&url)
            .timeout(Duration::from_secs(60))
            .header("Opentrons-Version", &self.opentrons_version)
            .multipart(form)
            .send()
            .await
            .map_err(|e| format!("POST /dataFiles failed: {}", e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("POST /dataFiles returned {}: {}", status, text));
        }

        let body: Value = resp
            .json()
            .await
            .map_err(|e| format!("POST /dataFiles json error: {}", e))?;
        body["data"]["id"]
            .as_str()
            .map(|s| s.to_string())
            .ok_or_else(|| "missing data file id".to_string())
    }

    pub async fn get_labware_offsets(&self) -> Result<Vec<Value>, String> {
        let url = format!("{}/labwareOffsets", self.base_url);
        let resp = self
            .http
            .get(&url)
            .header("Opentrons-Version", &self.opentrons_version)
            .send()
            .await
            .map_err(|e| format!("GET /labwareOffsets failed: {}", e))?;

        if !resp.status().is_success() {
            return Ok(vec![]);
        }
        let body: Value = resp.json().await.unwrap_or_else(|_| json!({"data": []}));
        Ok(body["data"].as_array().cloned().unwrap_or_default())
    }

    pub async fn create_run(
        &self,
        protocol_id: &str,
        runtime_params: Value,
        runtime_files: Value,
    ) -> Result<String, String> {
        let url = format!("{}/runs", self.base_url);
        let payload = json!({
            "data": {
                "protocolId": protocol_id,
                "runTimeParameterValues": runtime_params,
                "runTimeParameterFiles": runtime_files
            }
        });
        let resp = self
            .http
            .post(&url)
            .header("Opentrons-Version", &self.opentrons_version)
            .json(&payload)
            .send()
            .await
            .map_err(|e| format!("POST /runs failed: {}", e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("POST /runs returned {}: {}", status, text));
        }

        let body: Value = resp
            .json()
            .await
            .map_err(|e| format!("POST /runs json error: {}", e))?;
        body["data"]["id"]
            .as_str()
            .map(|s| s.to_string())
            .ok_or_else(|| "missing run id".to_string())
    }

    pub async fn attach_labware_offsets(&self, run_id: &str, offsets: &[Value]) -> Result<(), String> {
        if offsets.is_empty() {
            return Ok(());
        }
        let url = format!("{}/runs/{}/labware_offsets", self.base_url, run_id);
        let payload = json!({ "data": offsets });
        let resp = self
            .http
            .post(&url)
            .header("Opentrons-Version", &self.opentrons_version)
            .json(&payload)
            .send()
            .await
            .map_err(|e| format!("POST labware_offsets failed: {}", e))?;

        if !resp.status().is_success() {
            tracing::warn!("POST labware_offsets returned {}", resp.status());
        }
        Ok(())
    }

    pub async fn issue_action(&self, run_id: &str, action_type: &str) -> Result<(), String> {
        let url = format!("{}/runs/{}/actions", self.base_url, run_id);
        let payload = json!({
            "data": {
                "actionType": action_type
            }
        });
        let resp = self
            .http
            .post(&url)
            .header("Opentrons-Version", &self.opentrons_version)
            .json(&payload)
            .send()
            .await
            .map_err(|e| format!("POST /runs/{}/actions failed: {}", run_id, e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("run action {} returned {}: {}", action_type, status, text));
        }
        Ok(())
    }

    pub async fn get_run(&self, run_id: &str) -> Result<Value, String> {
        let url = format!("{}/runs/{}", self.base_url, run_id);
        let resp = self
            .http
            .get(&url)
            .header("Opentrons-Version", &self.opentrons_version)
            .send()
            .await
            .map_err(|e| format!("GET /runs/{} failed: {}", run_id, e))?;

        if !resp.status().is_success() {
            return Err(format!("GET /runs/{} status {}", run_id, resp.status()));
        }
        resp.json::<Value>()
            .await
            .map_err(|e| format!("GET /runs json error: {}", e))
    }

    pub async fn get_run_commands(
        &self,
        run_id: &str,
        cursor: usize,
        page_length: usize,
    ) -> Result<Value, String> {
        let url = format!(
            "{}/runs/{}/commands?cursor={}&pageLength={}",
            self.base_url, run_id, cursor, page_length
        );
        let resp = self
            .http
            .get(&url)
            .header("Opentrons-Version", &self.opentrons_version)
            .send()
            .await
            .map_err(|e| format!("GET /runs/{}/commands failed: {}", run_id, e))?;

        if !resp.status().is_success() {
            return Err(format!(
                "GET /runs/{}/commands status {}",
                run_id,
                resp.status()
            ));
        }
        resp.json::<Value>()
            .await
            .map_err(|e| format!("GET /runs/{}/commands json error: {}", run_id, e))
    }

    pub async fn get_command_errors(&self, run_id: &str) -> Result<Vec<Value>, String> {
        let url = format!("{}/runs/{}/commandErrors", self.base_url, run_id);
        let resp = self
            .http
            .get(&url)
            .header("Opentrons-Version", &self.opentrons_version)
            .send()
            .await
            .map_err(|e| format!("GET commandErrors failed: {}", e))?;

        if !resp.status().is_success() {
            return Ok(vec![]);
        }
        let body: Value = resp.json().await.unwrap_or_else(|_| json!({"data": []}));
        Ok(body["data"].as_array().cloned().unwrap_or_default())
    }
}
