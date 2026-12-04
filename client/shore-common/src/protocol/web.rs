use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebPasswordLogin {
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebCodeLogin {
    pub code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum WebLogin {
    Password(WebPasswordLogin),
    Code(WebCodeLogin),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebSessionInfo {
    pub contract: String,
    pub protocol: u32,
    pub expires_at: u64,
    pub max_message_bytes: u32,
    pub max_pending_requests: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebLoginCode {
    pub code: String,
    pub expires_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WebProblemCode {
    Unauthorized,
    Forbidden,
    InvalidRequest,
    TooManyRequests,
    ReloadRequired,
    Unavailable,
    NotFound,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebProblem {
    pub code: WebProblemCode,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebArchiveExport {
    pub character: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WebArchivePhase {
    Uploading,
    Ready,
    Exporting,
    Importing,
    Imported,
    Failed,
    Uncertain,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "name", content = "data")]
pub enum WebArchiveResult {
    #[serde(rename = "export_character")]
    Export(super::operations::ExportCharacterResult),
    #[serde(rename = "import_character")]
    Import(super::operations::ImportCharacterResult),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebArchiveInfo {
    pub id: String,
    pub filename: String,
    pub bytes: u64,
    pub expires_at: u64,
    pub phase: WebArchivePhase,
    pub downloadable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<WebArchiveResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebArchiveList {
    pub archives: Vec<WebArchiveInfo>,
    pub max_upload_bytes: u64,
    pub max_expanded_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WebRequestPhase {
    Running,
    Uncertain,
    Completed,
    Failed,
    Cancelled,
    Superseded,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebRequestInfo {
    pub id: String,
    pub rid: String,
    pub operation: String,
    pub label: String,
    pub character: Option<String>,
    pub thread: Option<String>,
    pub started_at: u64,
    pub expires_at: u64,
    pub phase: WebRequestPhase,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub accepted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<super::operations::OperationResponse>,
    pub result_omitted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<super::server_msg::Error>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebRequestList {
    pub requests: Vec<WebRequestInfo>,
    pub max_records: u32,
    pub max_result_bytes: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebPreferences {
    pub values: std::collections::BTreeMap<String, String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WebDeviceKind {
    Browser,
    Cli,
    Automation,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebDevice {
    pub id: String,
    pub kind: WebDeviceKind,
    pub name: String,
    pub created_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operations: Option<Vec<String>>,
    pub current: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebDeviceList {
    pub devices: Vec<WebDevice>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebAutomationKey {
    pub name: String,
    pub operations: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebNewDevice {
    pub device: WebDevice,
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebDeviceChoice {
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebSignInStart {
    pub name: String,
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebSignInState {
    pub password_set: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebPassword {
    pub password: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebSignInGranted {
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebHello {
    pub server_name: String,
    pub server_version: String,
    pub characters: Vec<crate::protocol::types::CharacterInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_character: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_thread: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebTransfer {
    pub transfer: String,
    pub bytes: u64,
}
