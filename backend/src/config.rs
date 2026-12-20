use std::env;

#[derive(Clone, Debug)]
pub struct AppConfig {
    pub database_url: String,
    pub bind_addr: String,
    pub robot_url: String,
    pub opentrons_version: String,
    pub admin_pin: String,
    pub webhook_url: Option<String>,
    pub default_gap_policy: String,
    pub morning_run_time: String,
    pub morning_cutoff_time: String,
    pub afternoon_run_time: String,
    pub afternoon_cutoff_time: String,
    pub protocols_dir: String,
    pub labware_dir: String,
    pub git_commit_hash: String,
    pub github_repo_url: String,
    pub static_dir: Option<String>,
}

impl AppConfig {
    pub fn from_env() -> Self {
        Self {
            database_url: env::var("DATABASE_URL").unwrap_or_else(|_| {
                "postgres://opentrons:opentrons@db:5432/opentrons".to_string()
            }),
            bind_addr: env::var("BIND_ADDR").unwrap_or_else(|_| "0.0.0.0:8080".to_string()),
            robot_url: env::var("ROBOT_URL")
                .unwrap_or_else(|_| "http://mock-robot:31950".to_string())
                .trim_end_matches('/')
                .to_string(),
            opentrons_version: env::var("OPENTRONS_VERSION").unwrap_or_else(|_| "*".to_string()),
            admin_pin: env::var("ADMIN_PIN").unwrap_or_else(|_| "1234".to_string()),
            webhook_url: env::var("WEBHOOK_URL")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            default_gap_policy: env::var("DEFAULT_GAP_POLICY")
                .unwrap_or_else(|_| "new_column".to_string()),
            morning_run_time: env::var("MORNING_RUN_TIME").unwrap_or_else(|_| "10:30".to_string()),
            morning_cutoff_time: env::var("MORNING_CUTOFF_TIME")
                .unwrap_or_else(|_| "10:00".to_string()),
            afternoon_run_time: env::var("AFTERNOON_RUN_TIME")
                .unwrap_or_else(|_| "15:30".to_string()),
            afternoon_cutoff_time: env::var("AFTERNOON_CUTOFF_TIME")
                .unwrap_or_else(|_| "15:00".to_string()),
            protocols_dir: env::var("PROTOCOLS_DIR").unwrap_or_else(|_| "/app/protocols".to_string()),
            labware_dir: env::var("LABWARE_DIR").unwrap_or_else(|_| "/app/labware".to_string()),
            git_commit_hash: env::var("GIT_COMMIT_HASH").unwrap_or_else(|_| "dev-local".to_string()),
            github_repo_url: env::var("GITHUB_REPO_URL")
                .unwrap_or_else(|_| "https://github.com/LDM-lab-KUmed/Opentrons".to_string()),
            static_dir: env::var("STATIC_DIR")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
        }
    }
}
