use std::path::Path;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use reqwest::multipart::{Form, Part};
use reqwest::Client;
use serde_json::{json, Value};
use tokio::sync::{Mutex, Semaphore};

#[derive(Clone)]
pub struct RobotClient {
    http: Client,
    base_url: Arc<RwLock<String>>,
    opentrons_version: String,
    discover_lock: Arc<Mutex<()>>,
}

impl RobotClient {
    pub fn new(base_url: String, opentrons_version: String) -> Self {
        let http = Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .expect("failed to build reqwest client");
        Self {
            http,
            base_url: Arc::new(RwLock::new(base_url.trim_end_matches('/').to_string())),
            opentrons_version,
            discover_lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn current_url(&self) -> String {
        self.base_url
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn set_url(&self, new_url: String) {
        let clean = new_url.trim().trim_end_matches('/').to_string();
        if clean.is_empty() {
            return;
        }
        if let Ok(mut guard) = self.base_url.write() {
            *guard = clean;
        }
    }

    pub fn is_mock(&self) -> bool {
        let url = self.current_url().to_lowercase();
        url.contains("mock-robot") || url.contains("localhost") || url.contains("127.0.0.1")
    }

    /// Returns true if a `/health` JSON response comes from the local `mock-robot` simulator
    /// (e.g. `name: "Mock-Flex-01"`, `fw_version: "mock-1.0.0"`), so DHCP discovery NEVER locks onto it.
    pub fn is_mock_health_payload(body: &Value) -> bool {
        let name = body
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        let fw = body
            .get("fw_version")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        name.contains("mock") || fw.contains("mock")
    }

    async fn probe_url(http: &Client, opentrons_version: &str, url: &str) -> Option<(String, Value)> {
        let health_url = format!("{}/health", url.trim_end_matches('/'));
        let resp = http
            .get(&health_url)
            .timeout(Duration::from_millis(650))
            .header("Opentrons-Version", opentrons_version)
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let body: Value = resp.json().await.ok()?;
        // Never match our own local mock-robot container exposed on the host LAN IP
        if Self::is_mock_health_payload(&body) {
            return None;
        }
        // Verify this is genuinely a real Opentrons robot HTTP API response
        let is_opentrons = body.get("robot_model").is_some()
            || body.get("api_version").is_some()
            || body.get("name").is_some();
        if is_opentrons {
            Some((url.trim_end_matches('/').to_string(), body))
        } else {
            None
        }
    }

    /// Extracts `(a.b.c, port)` from an IPv4 HTTP URL like `http://10.5.79.97:31950`.
    fn parse_ipv4_subnet_and_port(url: &str) -> Option<(String, u16)> {
        let without_scheme = url
            .strip_prefix("http://")
            .or_else(|| url.strip_prefix("https://"))
            .unwrap_or(url);
        let host_port = without_scheme.split('/').next()?;
        let (host, port) = match host_port.rsplit_once(':') {
            Some((h, p)) => (h, p.parse::<u16>().unwrap_or(31950)),
            None => (host_port, 31950),
        };
        let octets: Vec<u8> = host
            .split('.')
            .filter_map(|s| s.parse::<u8>().ok())
            .collect();
        if octets.len() == 4 {
            Some((format!("{}.{}.{}", octets[0], octets[1], octets[2]), port))
        } else {
            None
        }
    }

    /// Automatically scans priority candidates and then the full `/24` subnet on port 31950
    /// (64 concurrent probes, ~2s total) to locate an Opentrons Flex whose DHCP IP changed.
    pub async fn discover_robot(&self, extra_candidates: &[String]) -> Option<(String, Value)> {
        if self.is_mock() {
            return None;
        }
        let _guard = self.discover_lock.lock().await;

        let current = self.current_url();
        let mut priority: Vec<String> = vec![current.clone()];
        for c in extra_candidates {
            let clean = c.trim().trim_end_matches('/').to_string();
            if !clean.is_empty() && !priority.contains(&clean) {
                priority.push(clean);
            }
        }

        // Phase 1: fast check of priority candidates (current, DB-saved, configured)
        for cand in &priority {
            if let Some(found) = Self::probe_url(&self.http, &self.opentrons_version, cand).await {
                self.set_url(found.0.clone());
                return Some(found);
            }
        }

        // Phase 2: parallel /24 subnet scan (e.g. 10.5.79.1..=254:31950)
        let (subnet_prefix, port) = priority
            .iter()
            .find_map(|u| Self::parse_ipv4_subnet_and_port(u))?;

        tracing::info!(
            "Robot unreachable at {}; scanning subnet {}.1-254:{} for Opentrons Flex...",
            current,
            subnet_prefix,
            port
        );

        let sem = Arc::new(Semaphore::new(64));
        let mut handles = Vec::with_capacity(254);
        for last_octet in 1u8..=254u8 {
            let cand = format!("http://{}.{}:{}", subnet_prefix, last_octet, port);
            if priority.contains(&cand) {
                continue;
            }
            let http = self.http.clone();
            let ver = self.opentrons_version.clone();
            let sem_cloned = sem.clone();
            handles.push(tokio::spawn(async move {
                let _permit = sem_cloned.acquire_owned().await.ok()?;
                Self::probe_url(&http, &ver, &cand).await
            }));
        }

        let mut discovered: Option<(String, Value)> = None;
        for h in handles {
            if let Ok(Some(found)) = h.await {
                if discovered.is_none() {
                    discovered = Some(found);
                }
            }
        }

        if let Some((ref new_url, _)) = discovered {
            tracing::info!("Auto-discovered Opentrons Flex at {} (was {})", new_url, current);
            self.set_url(new_url.clone());
        }
        discovered
    }

    pub async fn health(&self) -> Result<Value, String> {
        let url = format!("{}/health", self.current_url());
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

        let url = format!("{}/protocols", self.current_url());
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
        let url = format!("{}/protocols/{}/analyses", self.current_url(), protocol_id);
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
        let url = format!("{}/dataFiles", self.current_url());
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
        let url = format!("{}/labwareOffsets", self.current_url());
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
        let url = format!("{}/runs", self.current_url());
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
        let url = format!("{}/runs/{}/labware_offsets", self.current_url(), run_id);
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
        let url = format!("{}/runs/{}/actions", self.current_url(), run_id);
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
        let url = format!("{}/runs/{}", self.current_url(), run_id);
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
            self.current_url(), run_id, cursor, page_length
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
        let url = format!("{}/runs/{}/commandErrors", self.current_url(), run_id);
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

    /// Captures a single on-demand snapshot from the Opentrons Flex built-in deck camera
    /// (`POST /camera/picture`) so operators can visually inspect remaining tips without streaming video.
    pub async fn capture_camera_picture(&self) -> Result<(Vec<u8>, String), String> {
        let url = format!("{}/camera/picture", self.current_url());
        let resp = self
            .http
            .post(&url)
            .timeout(Duration::from_secs(12))
            .header("Opentrons-Version", &self.opentrons_version)
            .send()
            .await
            .map_err(|e| format!("POST /camera/picture failed: {}", e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let txt = resp.text().await.unwrap_or_default();
            return Err(format!("Flex camera status {}: {}", status, txt));
        }
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("image/jpeg")
            .to_string();
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("camera image read error: {}", e))?
            .to_vec();
        Ok((bytes, content_type))
    }
}
