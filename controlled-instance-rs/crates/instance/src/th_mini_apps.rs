use std::collections::HashSet;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

use chrono::{SecondsFormat, Utc};
use controlled_instance_core::atomic::write_json_atomic;
use controlled_instance_protocol::{
    ThMiniAppCapability, ThMiniAppMethodDescriptor, TH_MINI_APP_MAX_FRONTEND_PAGES,
    TH_MINI_APP_MAX_METHODS, TH_MINI_APP_MAX_OUTPUT_BYTES, TH_MINI_APP_MAX_PACKAGE_BYTES,
    TH_MINI_APP_MAX_PACKAGE_FILES, TH_MINI_APP_MAX_PACKAGE_FILE_BYTES, TH_MINI_APP_MAX_TIMEOUT_MS,
};
use flate2::read::GzDecoder;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use tar::{Archive, EntryType};
use thiserror::Error;
use uuid::Uuid;

pub const TH_MINI_APP_PACKAGE_MANIFEST_FILE: &str = "thapp.json";
pub const TH_MINI_APP_PACKAGE_SCHEMA_VERSION: u32 = 1;
const TH_MINI_APP_DEFAULT_WIDGET_MIN_HEIGHT: u64 = 200;
const TH_MINI_APP_DEFAULT_WIDGET_HEIGHT: u64 = 360;
const TH_MINI_APP_DEFAULT_WIDGET_MAX_HEIGHT: u64 = 720;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThMiniAppArtifactKind {
    Frontend,
    Backend,
}

impl ThMiniAppArtifactKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Frontend => "frontend",
            Self::Backend => "backend",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ThMiniAppPackageErrorCode {
    InvalidPackage,
    InvalidManifest,
    InvalidSchema,
    WrongPackageKind,
    UnsafePath,
    Symlink,
    NonRegularFile,
    MissingEntry,
    TooManyFiles,
    FileTooLarge,
    PackageTooLarge,
    DuplicateMethod,
    MissingDependency,
    UnsupportedEngine,
    UnsupportedAbi,
    RuntimeIncompatible,
}

impl ThMiniAppPackageErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InvalidPackage => "invalid_package",
            Self::InvalidManifest => "invalid_manifest",
            Self::InvalidSchema => "invalid_schema",
            Self::WrongPackageKind => "wrong_package_kind",
            Self::UnsafePath => "unsafe_path",
            Self::Symlink => "symlink",
            Self::NonRegularFile => "non_regular_file",
            Self::MissingEntry => "missing_entry",
            Self::TooManyFiles => "too_many_files",
            Self::FileTooLarge => "file_too_large",
            Self::PackageTooLarge => "package_too_large",
            Self::DuplicateMethod => "duplicate_method",
            Self::MissingDependency => "missing_dependency",
            Self::UnsupportedEngine => "unsupported_engine",
            Self::UnsupportedAbi => "unsupported_abi",
            Self::RuntimeIncompatible => "runtime_incompatible",
        }
    }
}

#[derive(Debug, Error)]
#[error("{message}")]
pub struct ThMiniAppPackageError {
    pub code: ThMiniAppPackageErrorCode,
    pub message: String,
    pub path: Option<String>,
}

impl ThMiniAppPackageError {
    fn new(code: ThMiniAppPackageErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            path: None,
        }
    }

    fn at(
        code: ThMiniAppPackageErrorCode,
        message: impl Into<String>,
        path: impl Into<String>,
    ) -> Self {
        Self {
            code,
            message: message.into(),
            path: Some(path.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppHostRequirements {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub safe_area: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_width: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_height: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppFrontendPage {
    pub path: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum ThMiniAppSurface {
    Tab,
    Widget,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppWidgetPreferences {
    #[serde(default = "default_widget_height")]
    pub default_height: u64,
    #[serde(default = "default_widget_min_height")]
    pub min_height: u64,
    #[serde(default = "default_widget_max_height")]
    pub max_height: u64,
}

fn default_widget_min_height() -> u64 {
    TH_MINI_APP_DEFAULT_WIDGET_MIN_HEIGHT
}

fn default_widget_height() -> u64 {
    TH_MINI_APP_DEFAULT_WIDGET_HEIGHT
}

fn default_widget_max_height() -> u64 {
    TH_MINI_APP_DEFAULT_WIDGET_MAX_HEIGHT
}

fn default_agent_timeout_ms() -> u64 {
    controlled_instance_protocol::TH_MINI_APP_DEFAULT_TIMEOUT_MS
}

fn default_agent_max_output_bytes() -> u64 {
    controlled_instance_protocol::TH_MINI_APP_DEFAULT_MAX_OUTPUT_BYTES
}

fn default_frontend_surfaces() -> Vec<ThMiniAppSurface> {
    vec![ThMiniAppSurface::Tab]
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppFrontendConfig {
    pub entry: String,
    pub renderer: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<ThMiniAppHostRequirements>,
    /// Reserved navigation catalog for a future host-managed multi-page frontend.
    /// The current runtime still loads only `entry`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pages: Option<Vec<ThMiniAppFrontendPage>>,
    #[serde(default = "default_frontend_surfaces")]
    pub surfaces: Vec<ThMiniAppSurface>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub widget: Option<ThMiniAppWidgetPreferences>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppNodeDependency {
    pub specifier: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppNodeRuntime {
    pub version_range: String,
    #[serde(default)]
    pub dependencies: Vec<ThMiniAppNodeDependency>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppBackendRuntime {
    pub engine: String,
    pub abi_version: u64,
    pub entry: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node: Option<ThMiniAppNodeRuntime>,
}

const HOST_PERMISSIONS: &[&str] = &["session.read", "session.write"];
const BACKEND_OPERATIONS: &[&str] = &[
    "storage", "fs.read", "fs.write", "ai.read", "ai.write", "http",
];

#[derive(Debug, Default, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ThMiniAppPermissionMode {
    #[default]
    Declarative,
    Enforced,
}

fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ThMiniAppBackendMethod {
    #[serde(flatten)]
    pub descriptor: ThMiniAppMethodDescriptor,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub operations: Option<Vec<String>>,
}

impl std::ops::Deref for ThMiniAppBackendMethod {
    type Target = ThMiniAppMethodDescriptor;

    fn deref(&self) -> &Self::Target {
        &self.descriptor
    }
}

impl ThMiniAppBackendMethod {
    pub(crate) fn effective_grants(
        &self,
        mode: ThMiniAppPermissionMode,
        mut available: Vec<ThMiniAppCapability>,
    ) -> (Vec<ThMiniAppCapability>, Option<Vec<String>>) {
        let operations = match mode {
            ThMiniAppPermissionMode::Declarative => None,
            ThMiniAppPermissionMode::Enforced if !self.capabilities.is_empty() => {
                available.retain(|capability| self.capabilities.contains(capability));
                None
            }
            ThMiniAppPermissionMode::Enforced => Some(self.operations.clone().unwrap_or_default()),
        };
        (available, operations)
    }

    pub fn catalog_descriptor(&self) -> ThMiniAppMethodDescriptor {
        // Compatibility for v0.0.85: file capabilities depend on the path, not just the operation.
        let mut descriptor = self.descriptor.clone();
        for operation in self.operations.iter().flatten() {
            let capability = match operation.split('.').next() {
                Some("storage") => ThMiniAppCapability::Storage,
                Some("ai") => ThMiniAppCapability::Ai,
                Some("http") => ThMiniAppCapability::HttpFetch,
                _ => continue,
            };
            if !descriptor.capabilities.contains(&capability) {
                descriptor.capabilities.push(capability);
            }
        }
        descriptor
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppBackendConfig {
    pub runtime: ThMiniAppBackendRuntime,
    pub methods: Vec<ThMiniAppBackendMethod>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppToolAnnotations {
    #[serde(default)]
    pub read_only_hint: bool,
    #[serde(default)]
    pub destructive_hint: bool,
    #[serde(default)]
    pub idempotent_hint: bool,
    #[serde(default)]
    pub open_world_hint: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "implementation", rename_all = "lowercase", deny_unknown_fields)]
pub enum ThMiniAppAgentTool {
    Backend {
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        description: String,
    },
    Frontend {
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        description: String,
        #[serde(rename = "inputSchema")]
        input_schema: Map<String, Value>,
        #[serde(rename = "outputSchema")]
        output_schema: Map<String, Value>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        annotations: Option<ThMiniAppToolAnnotations>,
        #[serde(rename = "timeoutMs", default = "default_agent_timeout_ms")]
        timeout_ms: u64,
        #[serde(rename = "maxOutputBytes", default = "default_agent_max_output_bytes")]
        max_output_bytes: u64,
    },
}

impl ThMiniAppAgentTool {
    pub fn name(&self) -> &str {
        match self {
            Self::Backend { name, .. } | Self::Frontend { name, .. } => name,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ThMiniAppHostConfig {
    pub permissions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppManifest {
    #[serde(
        rename = "permissionMode",
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub permission_mode: Option<ThMiniAppPermissionMode>,
    pub schema_version: u32,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mini_app_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub frontend: ThMiniAppFrontendConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backend: Option<ThMiniAppBackendConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<ThMiniAppAgentTool>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<ThMiniAppHostConfig>,
}

impl ThMiniAppManifest {
    pub fn effective_host_permissions(&self) -> Vec<String> {
        let mut grants = Vec::new();
        for permission in HOST_PERMISSIONS {
            if self.permission_mode == Some(ThMiniAppPermissionMode::Enforced)
                && !self
                    .host
                    .as_ref()
                    .is_some_and(|host| host.permissions.iter().any(|name| name == permission))
            {
                continue;
            }
            // Compatibility for v0.0.85: Bridge clients consume individual action grants.
            if *permission == "session.write" {
                grants.extend(["session.input", "session.send", "session.steer"].map(String::from));
            } else {
                grants.push(permission.to_string());
            }
        }
        grants
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppArtifactRef {
    pub kind: ThMiniAppArtifactKind,
    pub digest: String,
    pub size_bytes: u64,
    pub file_count: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppAppRevision {
    pub revision: u64,
    pub manifest_digest: String,
    pub frontend: ThMiniAppArtifactRef,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backend: Option<ThMiniAppArtifactRef>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppArtifactFile {
    pub path: String,
    pub size_bytes: u64,
    pub digest: String,
}

#[derive(Debug, Clone)]
pub struct ThMiniAppStoredArtifact {
    pub reference: ThMiniAppArtifactRef,
    pub files: Vec<ThMiniAppArtifactFile>,
    pub stored_at: String,
    /// Absolute private directory. Never expose this through a public API.
    pub root: PathBuf,
}

#[derive(Debug, Clone)]
pub struct ThMiniAppBackendPackage {
    pub permission_mode: ThMiniAppPermissionMode,
    pub tool_names: Vec<String>,
    pub artifact: ThMiniAppStoredArtifact,
    pub manifest: ThMiniAppBackendConfig,
    pub entry_path: PathBuf,
}

#[derive(Debug, Clone)]
pub struct ThMiniAppPreparedRevision {
    pub project_digest: String,
    pub revision: u64,
    pub manifest: ThMiniAppManifest,
    pub manifest_digest: String,
    pub frontend: ThMiniAppStoredArtifact,
    pub backend: Option<ThMiniAppStoredArtifact>,
    pub app_revision: ThMiniAppAppRevision,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppFrontendDelivery {
    #[serde(rename = "ref")]
    pub reference: ThMiniAppArtifactRef,
    pub entry: String,
    pub files: Vec<ThMiniAppArtifactFile>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ThMiniAppFrontendFile {
    pub path: String,
    pub content_type: String,
    pub bytes: Vec<u8>,
    pub reference: ThMiniAppArtifactRef,
}

const TH_MINI_APP_GC_DEFAULT_MINIMUM_AGE_MS: u64 = 10 * 60 * 1_000;
const TH_MINI_APP_GC_MAX_MINIMUM_AGE_MS: u64 = 7 * 24 * 60 * 60 * 1_000;
const TH_MINI_APP_GC_MAX_DIGESTS: usize = 100_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppPackageGcInput {
    pub deleted_app_ids: Vec<String>,
    pub live_project_digests: Vec<String>,
    pub live_manifest_digests: Vec<String>,
    pub live_frontend_digests: Vec<String>,
    pub live_backend_digests: Vec<String>,
    #[serde(default = "default_gc_minimum_age_ms")]
    pub minimum_age_ms: u64,
}

fn default_gc_minimum_age_ms() -> u64 {
    TH_MINI_APP_GC_DEFAULT_MINIMUM_AGE_MS
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppPackageGcResult {
    pub removed_manifest_digests: Vec<String>,
    pub removed_frontend_digests: Vec<String>,
    pub removed_backend_digests: Vec<String>,
    pub skipped_recent: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppStoreIngestResult {
    pub project_digest: String,
    pub manifest: ThMiniAppManifest,
    pub manifest_digest: String,
    pub frontend: ThMiniAppArtifactRef,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backend: Option<ThMiniAppArtifactRef>,
}

#[derive(Debug)]
pub struct ThMiniAppStoreIngestStaging {
    directory: PathBuf,
    archive_path: PathBuf,
    project_directory: PathBuf,
}

impl ThMiniAppStoreIngestStaging {
    pub fn archive_path(&self) -> &Path {
        &self.archive_path
    }
}

impl Drop for ThMiniAppStoreIngestStaging {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.directory);
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ThMiniAppPackageLimits {
    pub max_files: usize,
    pub max_file_bytes: u64,
    pub max_total_bytes: u64,
    pub max_path_length: usize,
}

impl Default for ThMiniAppPackageLimits {
    fn default() -> Self {
        Self {
            max_files: TH_MINI_APP_MAX_PACKAGE_FILES,
            max_file_bytes: TH_MINI_APP_MAX_PACKAGE_FILE_BYTES,
            max_total_bytes: TH_MINI_APP_MAX_PACKAGE_BYTES,
            max_path_length: 1_024,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredArtifactIndex {
    schema_version: u32,
    artifact: ThMiniAppArtifactRef,
    files: Vec<ThMiniAppArtifactFile>,
    stored_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredManifestIndex {
    schema_version: u32,
    digest: String,
    stored_at: String,
}

const ARTIFACT_INDEX_SCHEMA_VERSION: u32 = 1;

fn sha256_bytes(bytes: &[u8]) -> String {
    format!("sha256:{}", hex::encode(Sha256::digest(bytes)))
}

fn package_digest(files: &[ThMiniAppArtifactFile]) -> String {
    let mut hash = Sha256::new();
    hash.update(b"task-handoff:th-mini-app-package:v1\0");
    for file in files {
        hash.update(file.path.as_bytes());
        hash.update(b"\0");
        hash.update(file.size_bytes.to_string().as_bytes());
        hash.update(b"\0");
        hash.update(file.digest.as_bytes());
        hash.update(b"\n");
    }
    format!("sha256:{}", hex::encode(hash.finalize()))
}

fn canonicalize(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut entries: Vec<_> = map.into_iter().collect();
            entries.sort_by(|left, right| left.0.cmp(&right.0));
            let mut sorted = Map::new();
            for (key, item) in entries {
                sorted.insert(key, canonicalize(item));
            }
            Value::Object(sorted)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(canonicalize).collect()),
        other => other,
    }
}

pub fn canonical_th_mini_app_json(value: &Value) -> String {
    serde_json::to_string(&canonicalize(value.clone())).unwrap_or_else(|_| "null".to_string())
}

fn valid_digest(value: &str) -> bool {
    let Some(hex) = value.strip_prefix("sha256:") else {
        return false;
    };
    hex.len() == 64
        && hex
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn valid_relative_entry(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 1_024
        && !value.contains('\0')
        && !value.contains('\\')
        && !value.starts_with('/')
        && !value
            .split('/')
            .any(|segment| segment.is_empty() || segment == "." || segment == "..")
        && !(value.as_bytes().get(1) == Some(&b':'))
}

fn valid_method_id(value: &str) -> bool {
    let mut chars = value.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    value.len() <= 120
        && first.is_ascii_lowercase()
        && chars.all(|character| {
            character.is_ascii_lowercase()
                || character.is_ascii_digit()
                || matches!(character, '.' | '_' | '-')
        })
        && !(value.ends_with('.') || value.ends_with('_') || value.ends_with('-'))
}

fn is_html_entry(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    lower.ends_with(".html") || lower.ends_with(".htm") || lower.ends_with(".xhtml")
}

fn is_canonical_semver(value: &str) -> bool {
    static SEMVER: OnceLock<Regex> = OnceLock::new();
    let pattern = SEMVER.get_or_init(|| {
        Regex::new(
            r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-((?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$",
        )
        .expect("canonical SemVer regex")
    });
    value.len() <= 128 && pattern.is_match(value)
}

fn sorted_entries(directory: &Path) -> Result<Vec<fs::DirEntry>, ThMiniAppPackageError> {
    let mut entries = fs::read_dir(directory)
        .map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
    entries.sort_by_key(|entry| entry.file_name());
    Ok(entries)
}

fn safe_relative_path(
    root: &Path,
    candidate: &Path,
    limits: ThMiniAppPackageLimits,
) -> Result<String, ThMiniAppPackageError> {
    let relative = candidate.strip_prefix(root).map_err(|_| {
        ThMiniAppPackageError::new(
            ThMiniAppPackageErrorCode::UnsafePath,
            "Package entry escapes its root.",
        )
    })?;
    let mut parts = Vec::new();
    for component in relative.components() {
        let Component::Normal(value) = component else {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::UnsafePath,
                "Package path contains an absolute, current, or parent segment.",
            ));
        };
        let value = value.to_str().ok_or_else(|| {
            ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::UnsafePath,
                "Package path is not valid UTF-8.",
            )
        })?;
        if value.is_empty() || value.contains('\0') || value.contains('\\') {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::UnsafePath,
                "Package path is empty or uses unsupported separators.",
                value,
            ));
        }
        parts.push(value);
    }
    let value = parts.join("/");
    if value.is_empty() || value.len() > limits.max_path_length || !valid_relative_entry(&value) {
        return Err(ThMiniAppPackageError::new(
            ThMiniAppPackageErrorCode::UnsafePath,
            "Package path is empty, too long, or unsafe.",
        ));
    }
    Ok(value)
}

fn assert_source_directory(source: &Path) -> Result<PathBuf, ThMiniAppPackageError> {
    let metadata = fs::symlink_metadata(source).map_err(|error| {
        ThMiniAppPackageError::new(
            ThMiniAppPackageErrorCode::InvalidPackage,
            format!("Package source is unavailable: {error}"),
        )
    })?;
    if metadata.file_type().is_symlink() {
        return Err(ThMiniAppPackageError::new(
            ThMiniAppPackageErrorCode::Symlink,
            "Package source must not be a symbolic link.",
        ));
    }
    if !metadata.is_dir() {
        return Err(ThMiniAppPackageError::new(
            ThMiniAppPackageErrorCode::InvalidPackage,
            "Package source must be a directory.",
        ));
    }
    fs::canonicalize(source).map_err(|error| {
        ThMiniAppPackageError::new(
            ThMiniAppPackageErrorCode::InvalidPackage,
            format!("Package source is unavailable: {error}"),
        )
    })
}

fn project_entry(
    root: &Path,
    name: &str,
    required: bool,
) -> Result<Option<PathBuf>, ThMiniAppPackageError> {
    let candidate = root.join(name);
    let metadata = match fs::symlink_metadata(&candidate) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && !required => {
            return Ok(None);
        }
        Err(error) => {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidPackage,
                format!("Project {name}/ directory is unavailable: {error}"),
                name,
            ));
        }
    };
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidPackage,
            format!("{name}/ must be a real directory."),
            name,
        ));
    }
    Ok(Some(candidate))
}

fn copy_tree(
    root: &Path,
    target: &Path,
    limits: ThMiniAppPackageLimits,
) -> Result<(), ThMiniAppPackageError> {
    fn copy_directory(
        root: &Path,
        source_directory: &Path,
        target_directory: &Path,
        limits: ThMiniAppPackageLimits,
        file_count: &mut usize,
        total_bytes: &mut u64,
    ) -> Result<(), ThMiniAppPackageError> {
        for entry in sorted_entries(source_directory)? {
            let source = entry.path();
            let relative = safe_relative_path(root, &source, limits)?;
            let target_path = target_directory.join(entry.file_name());
            let metadata = fs::symlink_metadata(&source).map_err(|error| {
                ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidPackage,
                    error.to_string(),
                    &relative,
                )
            })?;
            if metadata.file_type().is_symlink() {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::Symlink,
                    "Packages must not contain symbolic links.",
                    relative,
                ));
            }
            if metadata.is_dir() {
                fs::create_dir_all(&target_path).map_err(|error| {
                    ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::InvalidPackage,
                        error.to_string(),
                        &relative,
                    )
                })?;
                restrict_path(&target_path, 0o700)?;
                copy_directory(root, &source, &target_path, limits, file_count, total_bytes)?;
                continue;
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if metadata.nlink() > 1 {
                    return Err(ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::NonRegularFile,
                        "Packages must not contain hard links.",
                        relative,
                    ));
                }
            }
            if !metadata.is_file() {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::NonRegularFile,
                    "Packages may contain only regular files and directories.",
                    relative,
                ));
            }
            *file_count += 1;
            if *file_count > limits.max_files {
                return Err(ThMiniAppPackageError::new(
                    ThMiniAppPackageErrorCode::TooManyFiles,
                    format!("Package contains more than {} files.", limits.max_files),
                ));
            }
            if metadata.len() > limits.max_file_bytes {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::FileTooLarge,
                    format!("Package file exceeds {} bytes.", limits.max_file_bytes),
                    relative,
                ));
            }
            *total_bytes = total_bytes.saturating_add(metadata.len());
            if *total_bytes > limits.max_total_bytes {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::PackageTooLarge,
                    format!("Package exceeds {} bytes.", limits.max_total_bytes),
                    relative,
                ));
            }
            fs::copy(&source, &target_path).map_err(|error| {
                ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidPackage,
                    error.to_string(),
                    &relative,
                )
            })?;
            restrict_path(&target_path, 0o600)?;
        }
        Ok(())
    }

    let mut file_count = 0;
    let mut total_bytes = 0;
    copy_directory(
        root,
        root,
        target,
        limits,
        &mut file_count,
        &mut total_bytes,
    )
}

fn inspect_tree(
    root: &Path,
    limits: ThMiniAppPackageLimits,
) -> Result<(Vec<ThMiniAppArtifactFile>, u64, String), ThMiniAppPackageError> {
    fn visit(
        root: &Path,
        directory: &Path,
        limits: ThMiniAppPackageLimits,
        files: &mut Vec<ThMiniAppArtifactFile>,
        total_bytes: &mut u64,
    ) -> Result<(), ThMiniAppPackageError> {
        for entry in sorted_entries(directory)? {
            let absolute = entry.path();
            let relative = safe_relative_path(root, &absolute, limits)?;
            let metadata = fs::symlink_metadata(&absolute).map_err(|error| {
                ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidPackage,
                    error.to_string(),
                    &relative,
                )
            })?;
            if metadata.file_type().is_symlink() {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::Symlink,
                    "Packages must not contain symbolic links.",
                    relative,
                ));
            }
            if metadata.is_dir() {
                visit(root, &absolute, limits, files, total_bytes)?;
                continue;
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if metadata.nlink() > 1 {
                    return Err(ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::NonRegularFile,
                        "Packages must not contain hard links.",
                        relative,
                    ));
                }
            }
            if !metadata.is_file() {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::NonRegularFile,
                    "Packages may contain only regular files and directories.",
                    relative,
                ));
            }
            if files.len() >= limits.max_files {
                return Err(ThMiniAppPackageError::new(
                    ThMiniAppPackageErrorCode::TooManyFiles,
                    format!("Package contains more than {} files.", limits.max_files),
                ));
            }
            if metadata.len() > limits.max_file_bytes {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::FileTooLarge,
                    format!("Package file exceeds {} bytes.", limits.max_file_bytes),
                    relative,
                ));
            }
            *total_bytes = total_bytes.saturating_add(metadata.len());
            if *total_bytes > limits.max_total_bytes {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::PackageTooLarge,
                    format!("Package exceeds {} bytes.", limits.max_total_bytes),
                    relative,
                ));
            }
            let bytes = fs::read(&absolute).map_err(|error| {
                ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidPackage,
                    error.to_string(),
                    &relative,
                )
            })?;
            files.push(ThMiniAppArtifactFile {
                path: relative,
                size_bytes: metadata.len(),
                digest: sha256_bytes(&bytes),
            });
        }
        Ok(())
    }

    let mut files = Vec::new();
    let mut total_bytes = 0;
    visit(root, root, limits, &mut files, &mut total_bytes)?;
    files.sort_by(|left, right| left.path.cmp(&right.path));
    let digest = package_digest(&files);
    Ok((files, total_bytes, digest))
}

fn validate_json_schema(
    schema: &Map<String, Value>,
    field: &str,
) -> Result<(), ThMiniAppPackageError> {
    jsonschema::validator_for(&Value::Object(schema.clone())).map_err(|error| {
        ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidSchema,
            format!("Invalid JSON Schema: {error}"),
            field,
        )
    })?;
    Ok(())
}

fn validate_frontend_config(
    manifest: &ThMiniAppFrontendConfig,
) -> Result<(), ThMiniAppPackageError> {
    if manifest.renderer != "web" || !valid_relative_entry(&manifest.entry) {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            "Frontend configuration has an invalid entry or renderer.",
            TH_MINI_APP_PACKAGE_MANIFEST_FILE,
        ));
    }
    if manifest.surfaces.is_empty() || manifest.surfaces.len() > 2 {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            "Frontend surfaces must contain between one and two entries.",
            "frontend.surfaces",
        ));
    }
    let mut surfaces = HashSet::new();
    for (index, surface) in manifest.surfaces.iter().enumerate() {
        if !surfaces.insert(*surface) {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "Frontend surfaces must not contain duplicates.",
                format!("frontend.surfaces[{index}]"),
            ));
        }
    }
    if let Some(widget) = manifest.widget.as_ref() {
        if !surfaces.contains(&ThMiniAppSurface::Widget) {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "frontend.widget requires the widget surface.",
                "frontend.widget",
            ));
        }
        if widget.min_height == 0
            || widget.default_height == 0
            || widget.max_height == 0
            || widget.min_height > 16_384
            || widget.default_height > 16_384
            || widget.max_height > 16_384
            || widget.min_height > widget.default_height
            || widget.default_height > widget.max_height
        {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "Widget heights must be positive and ordered minHeight <= defaultHeight <= maxHeight.",
                "frontend.widget",
            ));
        }
    }
    if let Some(pages) = manifest.pages.as_ref() {
        if pages.is_empty() || pages.len() > TH_MINI_APP_MAX_FRONTEND_PAGES {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                format!(
                    "Frontend page catalog must contain between 1 and {TH_MINI_APP_MAX_FRONTEND_PAGES} pages."
                ),
                TH_MINI_APP_PACKAGE_MANIFEST_FILE,
            ));
        }
        let mut paths = HashSet::new();
        for page in pages {
            if !valid_relative_entry(&page.path) || !is_html_entry(&page.path) {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidManifest,
                    "Frontend pages must use safe package-relative HTML paths.",
                    &page.path,
                ));
            }
            if !paths.insert(page.path.as_str()) {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidManifest,
                    format!(
                        "Frontend page path {} is declared more than once.",
                        page.path
                    ),
                    &page.path,
                ));
            }
        }
        if !paths.contains(manifest.entry.as_str()) {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "The frontend entry must be included in the page catalog.",
                TH_MINI_APP_PACKAGE_MANIFEST_FILE,
            ));
        }
    }
    Ok(())
}

fn valid_agent_tool_name(value: &str) -> bool {
    let mut chars = value.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    value.len() <= 128
        && first.is_ascii_alphanumeric()
        && chars.all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
        })
}

fn validate_host_and_tools(manifest: &ThMiniAppManifest) -> Result<(), ThMiniAppPackageError> {
    if let Some(host) = &manifest.host {
        let mut seen = HashSet::new();
        for permission in &host.permissions {
            if !HOST_PERMISSIONS.contains(&permission.as_str()) || !seen.insert(permission) {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidManifest,
                    "Unknown or duplicate host permission.",
                    "host.permissions",
                ));
            }
        }
    }
    let Some(tools) = manifest.tools.as_ref() else {
        return Ok(());
    };
    if tools.len() > TH_MINI_APP_MAX_METHODS {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            format!("Agent catalog declares more than {TH_MINI_APP_MAX_METHODS} tools."),
            "tools",
        ));
    }
    let method_ids = manifest
        .backend
        .as_ref()
        .map(|backend| {
            backend
                .methods
                .iter()
                .map(|method| method.id.as_str())
                .collect::<HashSet<_>>()
        })
        .unwrap_or_default();
    let has_widget_surface = manifest
        .frontend
        .surfaces
        .contains(&ThMiniAppSurface::Widget);
    let mut names = HashSet::new();
    for (index, tool) in tools.iter().enumerate() {
        let name = tool.name();
        if !valid_agent_tool_name(name) || !names.insert(name) {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                format!("Agent tool name {name} is invalid or duplicated."),
                format!("tools[{index}].name"),
            ));
        }
        match tool {
            ThMiniAppAgentTool::Backend { description, .. } => {
                if !method_ids.contains(name) {
                    return Err(ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::InvalidManifest,
                        format!(
                            "Backend agent tool {name} must reference an existing backend method ID."
                        ),
                        format!("tools[{index}].name"),
                    ));
                }
                if description.trim().is_empty() || description.chars().count() > 4_000 {
                    return Err(ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::InvalidManifest,
                        "Agent tool descriptions must contain between 1 and 4000 characters.",
                        format!("tools[{index}].description"),
                    ));
                }
            }
            ThMiniAppAgentTool::Frontend {
                description,
                input_schema,
                output_schema,
                timeout_ms,
                max_output_bytes,
                ..
            } => {
                if !has_widget_surface {
                    return Err(ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::InvalidManifest,
                        format!("Frontend agent tool {name} requires the widget surface."),
                        format!("tools[{index}].implementation"),
                    ));
                }
                if description.trim().is_empty() || description.chars().count() > 4_000 {
                    return Err(ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::InvalidManifest,
                        "Agent tool descriptions must contain between 1 and 4000 characters.",
                        format!("tools[{index}].description"),
                    ));
                }
                validate_json_schema(input_schema, &format!("tools[{index}].inputSchema"))?;
                validate_json_schema(output_schema, &format!("tools[{index}].outputSchema"))?;
                if *timeout_ms == 0 || *timeout_ms > TH_MINI_APP_MAX_TIMEOUT_MS {
                    return Err(ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::InvalidManifest,
                        "Agent tool timeout is outside the supported range.",
                        format!("tools[{index}].timeoutMs"),
                    ));
                }
                if *max_output_bytes == 0 || *max_output_bytes > TH_MINI_APP_MAX_OUTPUT_BYTES {
                    return Err(ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::InvalidManifest,
                        "Agent tool output limit is outside the supported range.",
                        format!("tools[{index}].maxOutputBytes"),
                    ));
                }
            }
        }
        if let Some(title) = match tool {
            ThMiniAppAgentTool::Backend { title, .. }
            | ThMiniAppAgentTool::Frontend { title, .. } => title.as_deref(),
        } {
            if title.trim().is_empty() || title.chars().count() > 120 {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidManifest,
                    "Agent tool titles must contain between 1 and 120 characters.",
                    format!("tools[{index}].title"),
                ));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
fn parse_frontend_config(value: Value) -> Result<ThMiniAppFrontendConfig, ThMiniAppPackageError> {
    let manifest: ThMiniAppFrontendConfig = serde_json::from_value(value).map_err(|error| {
        ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            error.to_string(),
            TH_MINI_APP_PACKAGE_MANIFEST_FILE,
        )
    })?;
    validate_frontend_config(&manifest)?;
    Ok(manifest)
}

#[cfg(test)]
fn parse_backend_config(value: Value) -> Result<ThMiniAppBackendConfig, ThMiniAppPackageError> {
    let manifest: ThMiniAppBackendConfig = serde_json::from_value(value).map_err(|error| {
        ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            error.to_string(),
            TH_MINI_APP_PACKAGE_MANIFEST_FILE,
        )
    })?;
    validate_backend_config(&manifest)?;
    Ok(manifest)
}

fn validate_backend_config(manifest: &ThMiniAppBackendConfig) -> Result<(), ThMiniAppPackageError> {
    if !valid_relative_entry(&manifest.runtime.entry) {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::UnsafePath,
            "Backend entry must be a safe package-relative path.",
            &manifest.runtime.entry,
        ));
    }
    if manifest.runtime.engine != "node" {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::UnsupportedEngine,
            format!(
                "Backend engine {} is not supported.",
                manifest.runtime.engine
            ),
            TH_MINI_APP_PACKAGE_MANIFEST_FILE,
        ));
    }
    if manifest.runtime.abi_version == 0 || manifest.runtime.abi_version != 1 {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::UnsupportedAbi,
            "Backend ABI version is not supported.",
            TH_MINI_APP_PACKAGE_MANIFEST_FILE,
        ));
    }
    if !matches!(
        manifest.runtime.entry.rsplit('.').next(),
        Some("js" | "mjs" | "cjs")
    ) {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            "Node backend entry must be a JavaScript module.",
            &manifest.runtime.entry,
        ));
    }
    let node = manifest.runtime.node.as_ref().ok_or_else(|| {
        ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            "Node backends must declare a Node runtime range.",
            TH_MINI_APP_PACKAGE_MANIFEST_FILE,
        )
    })?;
    if node.version_range.trim().is_empty() || node.version_range.len() > 240 {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            "Node runtime version range is invalid.",
            TH_MINI_APP_PACKAGE_MANIFEST_FILE,
        ));
    }
    if node.dependencies.len() > 512 {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            "Backend declares too many Node dependencies.",
            TH_MINI_APP_PACKAGE_MANIFEST_FILE,
        ));
    }
    let mut dependency_paths = HashSet::new();
    for dependency in &node.dependencies {
        if dependency.specifier.trim().is_empty()
            || dependency.specifier.len() > 240
            || !valid_relative_entry(&dependency.path)
            || !dependency_paths.insert(dependency.path.clone())
        {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "Backend Node dependencies are invalid or duplicated.",
                &dependency.path,
            ));
        }
    }
    if manifest.methods.len() > TH_MINI_APP_MAX_METHODS {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            format!("Backend declares more than {TH_MINI_APP_MAX_METHODS} methods."),
            TH_MINI_APP_PACKAGE_MANIFEST_FILE,
        ));
    }
    let mut ids = HashSet::new();
    for (index, method) in manifest.methods.iter().enumerate() {
        if !valid_method_id(&method.id) || !ids.insert(method.id.clone()) {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::DuplicateMethod,
                format!("Backend method ID {} is invalid or duplicated.", method.id),
                format!("methods[{index}].id"),
            ));
        }
        if method.timeout_ms == 0 || method.timeout_ms > TH_MINI_APP_MAX_TIMEOUT_MS {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "Backend method timeout is outside the supported range.",
                format!("methods[{index}].timeoutMs"),
            ));
        }
        if method.max_output_bytes == 0 || method.max_output_bytes > TH_MINI_APP_MAX_OUTPUT_BYTES {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "Backend method output limit is outside the supported range.",
                format!("methods[{index}].maxOutputBytes"),
            ));
        }
        let mut capabilities = HashSet::new();
        for capability in &method.capabilities {
            if !capabilities.insert(*capability) {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidManifest,
                    format!(
                        "Capability {} is declared more than once.",
                        capability.as_str()
                    ),
                    format!("methods[{index}].capabilities"),
                ));
            }
        }
        if let Some(operations) = &method.operations {
            let mut seen = HashSet::new();
            if !capabilities.is_empty()
                || operations.iter().any(|operation| {
                    !BACKEND_OPERATIONS.contains(&operation.as_str()) || !seen.insert(operation)
                })
            {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidManifest,
                    "Use known, unique operations without legacy capabilities.",
                    format!("methods[{index}].operations"),
                ));
            }
        }
        validate_json_schema(
            &method.input_schema,
            &format!("methods[{index}].inputSchema"),
        )?;
        validate_json_schema(
            &method.output_schema,
            &format!("methods[{index}].outputSchema"),
        )?;
        let _ = method.effect;
    }
    Ok(())
}

fn parse_manifest(value: Value) -> Result<ThMiniAppManifest, ThMiniAppPackageError> {
    for key in ["tools", "host"] {
        if value.get(key).is_some_and(Value::is_null) {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "Optional fields cannot be null.",
                key,
            ));
        }
    }
    if value.get("icon").is_some_and(Value::is_null) {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            "Icon must be a project-relative image path inside frontend/.",
            "icon",
        ));
    }
    let mut manifest: ThMiniAppManifest = serde_json::from_value(value).map_err(|error| {
        ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            error.to_string(),
            TH_MINI_APP_PACKAGE_MANIFEST_FILE,
        )
    })?;
    if let Some(mini_app_id) = manifest.mini_app_id.as_mut() {
        let trimmed = mini_app_id.trim().to_string();
        if trimmed.is_empty() || trimmed.chars().count() > 160 {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "miniAppId must contain between 1 and 160 characters.",
                TH_MINI_APP_PACKAGE_MANIFEST_FILE,
            ));
        }
        *mini_app_id = trimmed;
    }
    if let Some(version) = manifest.version.as_deref() {
        if !is_canonical_semver(version) {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "version must be a canonical SemVer 2.0.0 version.",
                TH_MINI_APP_PACKAGE_MANIFEST_FILE,
            ));
        }
    }
    if manifest.schema_version != TH_MINI_APP_PACKAGE_SCHEMA_VERSION
        || manifest.kind != "th-mini-app"
        || manifest.name.trim().is_empty()
        || manifest.name.chars().count() > 120
        || manifest
            .description
            .as_deref()
            .is_some_and(|value| value.chars().count() > 500)
    {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            "The th-mini-app manifest has an invalid schema, kind, name, or description.",
            TH_MINI_APP_PACKAGE_MANIFEST_FILE,
        ));
    }
    if let Some(icon) = manifest.icon.as_mut() {
        *icon = icon.trim().to_owned();
        if !valid_relative_entry(icon)
            || !icon.starts_with("frontend/")
            || icon.contains(['?', '#', '%', ':'])
            || !matches!(
                icon.rsplit_once('.')
                    .map(|(_, ext)| ext.to_ascii_lowercase())
                    .as_deref(),
                Some("png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "avif" | "ico")
            )
        {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "Icon must be a project-relative image path inside frontend/.",
                "icon",
            ));
        }
    }
    validate_frontend_config(&manifest.frontend)?;
    if let Some(backend) = manifest.backend.as_ref() {
        validate_backend_config(backend)?;
    }
    // Compatibility for v0.0.85: normalize legacy send/steer declarations on read only.
    if manifest.permission_mode.is_none() {
        if let Some(host) = &mut manifest.host {
            let names: HashSet<_> = host.permissions.iter().map(String::as_str).collect();
            if names.len() == host.permissions.len()
                && names
                    .iter()
                    .all(|name| matches!(*name, "session.read" | "session.send" | "session.steer"))
                && (names.contains("session.send") || names.contains("session.steer"))
            {
                host.permissions.retain(|name| name == "session.read");
                host.permissions.push("session.write".into());
            }
        }
    }
    validate_host_and_tools(&manifest)?;
    Ok(manifest)
}

fn read_project_manifest(
    root: &Path,
) -> Result<(ThMiniAppManifest, String), ThMiniAppPackageError> {
    let path = root.join(TH_MINI_APP_PACKAGE_MANIFEST_FILE);
    let bytes = fs::read(&path).map_err(|error| {
        ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            error.to_string(),
            TH_MINI_APP_PACKAGE_MANIFEST_FILE,
        )
    })?;
    let value: Value = serde_json::from_slice(&bytes).map_err(|error| {
        ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            format!("Package manifest is not valid JSON: {error}"),
            TH_MINI_APP_PACKAGE_MANIFEST_FILE,
        )
    })?;
    Ok((parse_manifest(value)?, sha256_bytes(&bytes)))
}

fn require_entry(
    files: &[ThMiniAppArtifactFile],
    entry: &str,
    kind: ThMiniAppArtifactKind,
) -> Result<(), ThMiniAppPackageError> {
    if files.iter().any(|file| file.path == entry) {
        return Ok(());
    }
    Err(ThMiniAppPackageError::at(
        ThMiniAppPackageErrorCode::MissingEntry,
        format!("{} entry {entry} is missing.", kind.as_str()),
        entry,
    ))
}

fn inspect_frontend_package(
    package: &ThMiniAppManifest,
    root: &Path,
    limits: ThMiniAppPackageLimits,
) -> Result<(Vec<ThMiniAppArtifactFile>, u64, String), ThMiniAppPackageError> {
    let (files, size_bytes, digest) = inspect_tree(root, limits)?;
    let manifest = &package.frontend;
    if let Some(icon) = package.icon.as_deref() {
        if !files
            .iter()
            .any(|file| icon.strip_prefix("frontend/") == Some(file.path.as_str()))
        {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::MissingEntry,
                format!("Icon {icon} is missing."),
                icon,
            ));
        }
    }
    if !is_html_entry(&manifest.entry) {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::InvalidManifest,
            "Frontend entry must be an HTML document.",
            &manifest.entry,
        ));
    }
    require_entry(&files, &manifest.entry, ThMiniAppArtifactKind::Frontend)?;
    for page in manifest.pages.as_deref().unwrap_or_default() {
        require_entry(&files, &page.path, ThMiniAppArtifactKind::Frontend)?;
    }
    Ok((files, size_bytes, digest))
}

fn inspect_backend_package(
    manifest: &ThMiniAppBackendConfig,
    root: &Path,
    limits: ThMiniAppPackageLimits,
) -> Result<(Vec<ThMiniAppArtifactFile>, u64, String), ThMiniAppPackageError> {
    let (files, size_bytes, digest) = inspect_tree(root, limits)?;
    require_entry(
        &files,
        &manifest.runtime.entry,
        ThMiniAppArtifactKind::Backend,
    )?;
    for dependency in manifest
        .runtime
        .node
        .as_ref()
        .map(|node| node.dependencies.as_slice())
        .unwrap_or_default()
    {
        let prefix = format!("{}/", dependency.path);
        if !files
            .iter()
            .any(|file| file.path == dependency.path || file.path.starts_with(&prefix))
        {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::MissingDependency,
                format!(
                    "Declared Node dependency {} is missing from the package.",
                    dependency.specifier
                ),
                &dependency.path,
            ));
        }
    }
    Ok((files, size_bytes, digest))
}

pub fn bind_th_mini_app_revision(
    revision: u64,
    manifest_digest: &str,
    frontend: ThMiniAppArtifactRef,
    backend: Option<ThMiniAppArtifactRef>,
) -> Result<ThMiniAppAppRevision, ThMiniAppPackageError> {
    if revision == 0
        || !valid_digest(manifest_digest)
        || frontend.kind != ThMiniAppArtifactKind::Frontend
        || !valid_digest(&frontend.digest)
        || backend.as_ref().is_some_and(|value| {
            value.kind != ThMiniAppArtifactKind::Backend || !valid_digest(&value.digest)
        })
    {
        return Err(ThMiniAppPackageError::new(
            ThMiniAppPackageErrorCode::InvalidPackage,
            "App revision must bind a manifest, a frontend artifact, and an optional backend artifact with valid digests.",
        ));
    }
    Ok(ThMiniAppAppRevision {
        revision,
        manifest_digest: manifest_digest.to_string(),
        frontend,
        backend,
    })
}

pub(crate) fn restrict_path(path: &Path, mode: u32) -> Result<(), ThMiniAppPackageError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
    }
    #[cfg(not(unix))]
    let _ = (path, mode);
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StoreArchiveEntryKind {
    File,
    Directory,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct StoreArchiveEntry {
    path: String,
    kind: StoreArchiveEntryKind,
    size_bytes: u64,
}

fn archive_error(error: impl std::fmt::Display) -> ThMiniAppPackageError {
    ThMiniAppPackageError::new(
        ThMiniAppPackageErrorCode::InvalidPackage,
        format!("Store package archive is invalid: {error}"),
    )
}

fn decode_tar_path(bytes: &[u8]) -> String {
    let end = bytes
        .iter()
        .position(|byte| *byte == 0)
        .unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).into_owned()
}

fn store_archive_entry_kind(
    entry_type: EntryType,
) -> Result<StoreArchiveEntryKind, ThMiniAppPackageError> {
    match entry_type {
        EntryType::Regular => Ok(StoreArchiveEntryKind::File),
        EntryType::Directory => Ok(StoreArchiveEntryKind::Directory),
        EntryType::Link | EntryType::Symlink => Err(ThMiniAppPackageError::new(
            ThMiniAppPackageErrorCode::Symlink,
            "Packages must not contain symbolic links or hard links.",
        )),
        other => {
            let name = match other {
                EntryType::Char => "CharacterDevice",
                EntryType::Block => "BlockDevice",
                EntryType::Fifo => "FIFO",
                EntryType::Continuous => "ContiguousFile",
                EntryType::GNUSparse => "SparseFile",
                EntryType::GNULongName => "NextFileHasLongPath",
                EntryType::GNULongLink => "NextFileHasLongLinkpath",
                EntryType::XHeader => "ExtendedHeader",
                EntryType::XGlobalHeader => "GlobalExtendedHeader",
                _ => "unsupported",
            };
            Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::NonRegularFile,
                format!("Unsupported archive entry type {name}."),
            ))
        }
    }
}

fn normalize_store_archive_path(
    raw_path: &str,
    kind: StoreArchiveEntryKind,
    limits: ThMiniAppPackageLimits,
) -> Result<String, ThMiniAppPackageError> {
    if raw_path.is_empty() || raw_path.contains('\0') || raw_path.contains('\\') {
        let error = ThMiniAppPackageError::new(
            ThMiniAppPackageErrorCode::UnsafePath,
            "Archive path is empty or uses unsupported separators.",
        );
        return Err(if raw_path.is_empty() {
            error
        } else {
            ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::UnsafePath,
                "Archive path is empty or uses unsupported separators.",
                raw_path,
            )
        });
    }
    let mut value = raw_path;
    while let Some(rest) = value.strip_prefix("./") {
        value = rest;
    }
    if value == "." || value.is_empty() {
        if kind == StoreArchiveEntryKind::Directory {
            return Ok(String::new());
        }
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::UnsafePath,
            "Archive file path is empty.",
            raw_path,
        ));
    }
    if kind == StoreArchiveEntryKind::Directory {
        while let Some(rest) = value.strip_suffix('/') {
            value = rest;
        }
    } else if value.ends_with('/') {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::UnsafePath,
            "Archive file path must not end with a slash.",
            raw_path,
        ));
    }
    if value.len() > limits.max_path_length {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::UnsafePath,
            "Archive path exceeds the maximum length.",
            value,
        ));
    }
    let windows_drive = value.as_bytes().get(1) == Some(&b':')
        && value
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphabetic);
    if value.starts_with('/') || windows_drive {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::UnsafePath,
            "Archive path must be relative to the package root.",
            value,
        ));
    }
    if value
        .split('/')
        .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::UnsafePath,
            "Archive path contains an empty, current, or parent segment.",
            value,
        ));
    }
    if !valid_relative_entry(value) {
        return Err(ThMiniAppPackageError::at(
            ThMiniAppPackageErrorCode::UnsafePath,
            "Archive path is unsafe.",
            value,
        ));
    }
    Ok(value.to_string())
}

fn archive_entry_info<R: Read>(
    entry: &tar::Entry<'_, R>,
    limits: ThMiniAppPackageLimits,
) -> Result<(StoreArchiveEntryKind, String, u64), ThMiniAppPackageError> {
    let raw_path = decode_tar_path(&entry.path_bytes());
    let mut kind = store_archive_entry_kind(entry.header().entry_type())?;
    if kind == StoreArchiveEntryKind::File && raw_path.ends_with('/') {
        kind = StoreArchiveEntryKind::Directory;
    }
    let normalized = normalize_store_archive_path(&raw_path, kind, limits)?;
    let size_bytes = if kind == StoreArchiveEntryKind::File {
        entry.size()
    } else {
        0
    };
    Ok((kind, normalized, size_bytes))
}

fn assert_gzip_archive(path: &Path) -> Result<(), ThMiniAppPackageError> {
    let mut file = fs::File::open(path).map_err(archive_error)?;
    let mut magic = [0_u8; 2];
    let valid = file.read_exact(&mut magic).is_ok() && magic == [0x1f, 0x8b];
    if !valid {
        return Err(ThMiniAppPackageError::new(
            ThMiniAppPackageErrorCode::InvalidPackage,
            "Store packages must be gzip-compressed tar archives.",
        ));
    }
    Ok(())
}

fn file_size_and_digest(path: &Path) -> Result<(u64, String), ThMiniAppPackageError> {
    let metadata = fs::symlink_metadata(path).map_err(archive_error)?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(ThMiniAppPackageError::new(
            ThMiniAppPackageErrorCode::InvalidPackage,
            "Package archive must be a regular file.",
        ));
    }
    let size_bytes = metadata.len();
    let mut file = fs::File::open(path).map_err(archive_error)?;
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(archive_error)?;
        if read == 0 {
            break;
        }
        hash.update(&buffer[..read]);
    }
    Ok((
        size_bytes,
        format!("sha256:{}", hex::encode(hash.finalize())),
    ))
}

fn inspect_store_archive(
    path: &Path,
    limits: ThMiniAppPackageLimits,
) -> Result<Vec<StoreArchiveEntry>, ThMiniAppPackageError> {
    let file = fs::File::open(path).map_err(archive_error)?;
    let mut archive = Archive::new(GzDecoder::new(file));
    let entries = archive.entries().map_err(archive_error)?;
    let mut inspected = Vec::new();
    let mut seen = HashSet::new();
    let mut file_paths = HashSet::new();
    let mut file_count = 0_usize;
    let mut total_bytes = 0_u64;
    for entry in entries {
        let entry = entry.map_err(archive_error)?;
        let (kind, normalized, size_bytes) = archive_entry_info(&entry, limits)?;
        if kind == StoreArchiveEntryKind::Directory && normalized.is_empty() {
            continue;
        }
        let folded = normalized.to_lowercase();
        if !seen.insert(folded.clone()) {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidPackage,
                format!("Archive contains duplicate path {normalized}."),
                &normalized,
            ));
        }
        if kind == StoreArchiveEntryKind::File {
            if file_count >= limits.max_files {
                return Err(ThMiniAppPackageError::new(
                    ThMiniAppPackageErrorCode::TooManyFiles,
                    format!("Package contains more than {} files.", limits.max_files),
                ));
            }
            if size_bytes > limits.max_file_bytes {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::FileTooLarge,
                    format!("Package file exceeds {} bytes.", limits.max_file_bytes),
                    &normalized,
                ));
            }
            total_bytes = total_bytes.saturating_add(size_bytes);
            if total_bytes > limits.max_total_bytes {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::PackageTooLarge,
                    format!("Package exceeds {} bytes.", limits.max_total_bytes),
                    &normalized,
                ));
            }
            file_count += 1;
            file_paths.insert(folded);
        }
        inspected.push(StoreArchiveEntry {
            path: normalized,
            kind,
            size_bytes,
        });
    }
    for file_path in &file_paths {
        let segments = file_path.split('/').collect::<Vec<_>>();
        for index in 1..segments.len() {
            let parent = segments[..index].join("/");
            if file_paths.contains(&parent) {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidPackage,
                    "Archive contains a file that is also used as a directory.",
                    &parent,
                ));
            }
        }
    }
    Ok(inspected)
}

fn create_package_directory(root: &Path, directory: &Path) -> Result<(), ThMiniAppPackageError> {
    let relative = directory.strip_prefix(root).map_err(|_| {
        ThMiniAppPackageError::new(
            ThMiniAppPackageErrorCode::UnsafePath,
            "Archive directory escapes the staging root.",
        )
    })?;
    let mut current = root.to_path_buf();
    for component in relative.components() {
        let Component::Normal(segment) = component else {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::UnsafePath,
                "Archive directory contains an unsafe segment.",
            ));
        };
        current.push(segment);
        fs::create_dir_all(&current).map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
        restrict_path(&current, 0o700)?;
    }
    Ok(())
}

fn extract_store_archive(
    path: &Path,
    project_directory: &Path,
    expected_entries: &[StoreArchiveEntry],
    limits: ThMiniAppPackageLimits,
) -> Result<(), ThMiniAppPackageError> {
    let file = fs::File::open(path).map_err(archive_error)?;
    let mut archive = Archive::new(GzDecoder::new(file));
    let entries = archive.entries().map_err(archive_error)?;
    let mut index = 0_usize;
    for entry in entries {
        let mut entry = entry.map_err(archive_error)?;
        let (kind, normalized, size_bytes) = archive_entry_info(&entry, limits)?;
        if kind == StoreArchiveEntryKind::Directory && normalized.is_empty() {
            continue;
        }
        let Some(expected) = expected_entries.get(index) else {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "Archive contains unexpected trailing entries.",
                &normalized,
            ));
        };
        if expected.path != normalized || expected.kind != kind || expected.size_bytes != size_bytes
        {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "Archive contents changed during validation.",
                &normalized,
            ));
        }
        index += 1;
        let mut destination = project_directory.to_path_buf();
        for segment in normalized.split('/') {
            destination.push(segment);
        }
        match kind {
            StoreArchiveEntryKind::Directory => {
                create_package_directory(project_directory, &destination)?;
            }
            StoreArchiveEntryKind::File => {
                let parent = destination.parent().ok_or_else(|| {
                    ThMiniAppPackageError::new(
                        ThMiniAppPackageErrorCode::UnsafePath,
                        "Archive file has no parent directory.",
                    )
                })?;
                create_package_directory(project_directory, parent)?;
                let mut output = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&destination)
                    .map_err(|error| {
                        ThMiniAppPackageError::at(
                            ThMiniAppPackageErrorCode::InvalidPackage,
                            error.to_string(),
                            &normalized,
                        )
                    })?;
                let copied = io::copy(&mut entry, &mut output).map_err(|error| {
                    ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::InvalidPackage,
                        error.to_string(),
                        &normalized,
                    )
                })?;
                output.flush().map_err(|error| {
                    ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::InvalidPackage,
                        error.to_string(),
                        &normalized,
                    )
                })?;
                if copied != expected.size_bytes {
                    return Err(ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::InvalidPackage,
                        "Archive entry is shorter than declared.",
                        &normalized,
                    ));
                }
                restrict_path(&destination, 0o600)?;
            }
        }
    }
    if index != expected_entries.len() {
        return Err(ThMiniAppPackageError::new(
            ThMiniAppPackageErrorCode::InvalidPackage,
            "Archive contains unexpected trailing entries.",
        ));
    }
    Ok(())
}

pub struct ThMiniAppPackageStore {
    root: PathBuf,
    limits: ThMiniAppPackageLimits,
    initialized: bool,
}

impl ThMiniAppPackageStore {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            limits: ThMiniAppPackageLimits::default(),
            initialized: false,
        }
    }

    pub fn with_limits(root: impl Into<PathBuf>, limits: ThMiniAppPackageLimits) -> Self {
        Self {
            root: root.into(),
            limits,
            initialized: false,
        }
    }

    pub fn limits(&self) -> ThMiniAppPackageLimits {
        self.limits
    }

    fn init(&mut self) -> Result<(), ThMiniAppPackageError> {
        if self.initialized {
            return Ok(());
        }
        for directory in [
            self.root.clone(),
            self.root.join("frontend"),
            self.root.join("backend"),
            self.root.join("manifests"),
            self.root.join("projects"),
            self.root.join("index"),
            self.root.join("index").join("frontend"),
            self.root.join("index").join("backend"),
            self.root.join("index").join("manifests"),
            self.root.join("staging"),
        ] {
            fs::create_dir_all(&directory).map_err(|error| {
                ThMiniAppPackageError::new(
                    ThMiniAppPackageErrorCode::InvalidPackage,
                    error.to_string(),
                )
            })?;
            restrict_path(&directory, 0o700)?;
        }
        for entry in fs::read_dir(self.root.join("staging")).map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })? {
            let entry = entry.map_err(|error| {
                ThMiniAppPackageError::new(
                    ThMiniAppPackageErrorCode::InvalidPackage,
                    error.to_string(),
                )
            })?;
            let _ = fs::remove_dir_all(entry.path());
        }
        self.initialized = true;
        Ok(())
    }

    fn package_dir(&self, kind: ThMiniAppArtifactKind, digest: &str) -> PathBuf {
        self.root
            .join(kind.as_str())
            .join(digest.trim_start_matches("sha256:"))
    }

    fn index_file(&self, kind: ThMiniAppArtifactKind, digest: &str) -> PathBuf {
        self.root
            .join("index")
            .join(kind.as_str())
            .join(format!("{}.json", digest.trim_start_matches("sha256:")))
    }

    fn manifest_dir(&self, digest: &str) -> PathBuf {
        self.root
            .join("manifests")
            .join(digest.trim_start_matches("sha256:"))
    }

    fn manifest_file(&self, digest: &str) -> PathBuf {
        self.manifest_dir(digest)
            .join(TH_MINI_APP_PACKAGE_MANIFEST_FILE)
    }

    fn manifest_index_file(&self, digest: &str) -> PathBuf {
        self.root
            .join("index")
            .join("manifests")
            .join(format!("{}.json", digest.trim_start_matches("sha256:")))
    }

    fn write_manifest_index(&self, digest: &str) -> Result<(), ThMiniAppPackageError> {
        write_json_atomic(
            &self.manifest_index_file(digest),
            &StoredManifestIndex {
                schema_version: ARTIFACT_INDEX_SCHEMA_VERSION,
                digest: digest.to_string(),
                stored_at: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
            },
            Some(0o600),
        )
        .map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })
    }

    fn store_manifest(
        &mut self,
        source: &Path,
        digest: &str,
    ) -> Result<ThMiniAppManifest, ThMiniAppPackageError> {
        let target = self.manifest_file(digest);
        if target.exists() {
            return self.read_manifest(digest).map(|value| value.0);
        }
        let directory = self.manifest_dir(digest);
        fs::create_dir_all(&directory).map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
        restrict_path(&directory, 0o700)?;
        fs::copy(source, &target).map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
        restrict_path(&target, 0o600)?;
        self.write_manifest_index(digest)?;
        self.read_manifest(digest).map(|value| value.0)
    }

    pub fn read_manifest(
        &mut self,
        digest: &str,
    ) -> Result<(ThMiniAppManifest, String), ThMiniAppPackageError> {
        self.init()?;
        if !valid_digest(digest) {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "Manifest digest is invalid.",
                digest,
            ));
        }
        let path = self.manifest_file(digest);
        let bytes = fs::read(&path).map_err(|error| {
            ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                error.to_string(),
                TH_MINI_APP_PACKAGE_MANIFEST_FILE,
            )
        })?;
        if sha256_bytes(&bytes) != digest {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "Stored th-mini-app manifest no longer matches its digest.",
                TH_MINI_APP_PACKAGE_MANIFEST_FILE,
            ));
        }
        let value: Value = serde_json::from_slice(&bytes).map_err(|error| {
            ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                format!("Stored th-mini-app manifest is not valid JSON: {error}"),
                TH_MINI_APP_PACKAGE_MANIFEST_FILE,
            )
        })?;
        let stored_at = fs::read(self.manifest_index_file(digest))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<StoredManifestIndex>(&bytes).ok())
            .map(|index| index.stored_at)
            .unwrap_or_else(|| Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true));
        Ok((parse_manifest(value)?, stored_at))
    }

    fn write_index(&self, artifact: &ThMiniAppStoredArtifact) -> Result<(), ThMiniAppPackageError> {
        let index = StoredArtifactIndex {
            schema_version: ARTIFACT_INDEX_SCHEMA_VERSION,
            artifact: artifact.reference.clone(),
            files: artifact.files.clone(),
            stored_at: artifact.stored_at.clone(),
        };
        write_json_atomic(
            &self.index_file(artifact.reference.kind, &artifact.reference.digest),
            &index,
            Some(0o600),
        )
        .map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })
    }

    fn store_tree(
        &mut self,
        kind: ThMiniAppArtifactKind,
        source: PathBuf,
        digest: String,
        size_bytes: u64,
        files: Vec<ThMiniAppArtifactFile>,
    ) -> Result<ThMiniAppStoredArtifact, ThMiniAppPackageError> {
        let reference = ThMiniAppArtifactRef {
            kind,
            digest,
            size_bytes,
            file_count: files.len() as u64,
        };
        let target = self.package_dir(kind, &reference.digest);
        if target.exists() {
            return self.read_artifact(kind, &reference.digest, true);
        }
        fs::create_dir_all(target.parent().expect("artifact parent")).map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
        fs::rename(&source, &target).map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
        let artifact = self.stored_artifact(target, reference, files);
        self.write_index(&artifact)?;
        Ok(artifact)
    }

    fn store_project(&self, source: &Path) -> Result<String, ThMiniAppPackageError> {
        let (_, _, digest) = inspect_tree(source, self.limits)?;
        let target = self.root.join("projects").join(&digest[7..]);
        if !target.exists() {
            let staging = self
                .root
                .join("staging")
                .join(format!("snapshot-{}", Uuid::new_v4()));
            self.copy_project(source, &staging)?;
            if let Err(error) = fs::rename(&staging, target) {
                let _ = fs::remove_dir_all(staging);
                return Err(ThMiniAppPackageError::new(
                    ThMiniAppPackageErrorCode::InvalidPackage,
                    error.to_string(),
                ));
            }
        }
        self.verify_project(&digest)?;
        Ok(digest)
    }

    fn copy_project(&self, source: &Path, target: &Path) -> Result<(), ThMiniAppPackageError> {
        fs::create_dir(target).map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
        let result =
            restrict_path(target, 0o700).and_then(|_| copy_tree(source, target, self.limits));
        if result.is_err() {
            let _ = fs::remove_dir_all(target);
        }
        result
    }

    pub fn verify_project(&self, digest: &str) -> Result<PathBuf, ThMiniAppPackageError> {
        if !valid_digest(digest) {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "Invalid project digest.",
            ));
        }
        let source = assert_source_directory(&self.root.join("projects").join(&digest[7..]))?;
        if inspect_tree(&source, self.limits)?.2 != digest {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "Managed project is missing or modified.",
            ));
        }
        Ok(source)
    }

    pub fn checkout_project(
        &self,
        digest: &str,
        workspace: &Path,
    ) -> Result<PathBuf, ThMiniAppPackageError> {
        let source = self.verify_project(digest)?;
        let target = workspace.join(format!("mini-app-{}", Uuid::new_v4()));
        self.copy_project(&source, &target)?;
        Ok(target)
    }

    pub fn import_project(
        &mut self,
        source: impl AsRef<Path>,
    ) -> Result<ThMiniAppPreparedRevision, ThMiniAppPackageError> {
        self.init()?;
        let source = assert_source_directory(source.as_ref())?;
        let staging = self
            .root
            .join("staging")
            .join(format!("project-{}", Uuid::new_v4()));
        fs::create_dir_all(&staging).map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
        let result = (|| {
            copy_tree(&source, &staging, self.limits)?;
            let (manifest, manifest_digest) = read_project_manifest(&staging)?;
            let project_digest = self.store_project(&staging)?;
            let frontend_root =
                project_entry(&staging, "frontend", true)?.expect("required frontend directory");
            let frontend_source = staging.join(format!("frontend-{}", Uuid::new_v4()));
            fs::rename(&frontend_root, &frontend_source).map_err(|error| {
                ThMiniAppPackageError::new(
                    ThMiniAppPackageErrorCode::InvalidPackage,
                    error.to_string(),
                )
            })?;
            let (frontend_files, frontend_size, frontend_digest) =
                inspect_frontend_package(&manifest, &frontend_source, self.limits)?;
            let backend_root = project_entry(&staging, "backend", manifest.backend.is_some())?;
            if manifest.backend.is_none() && backend_root.is_some() {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidManifest,
                    "The project contains backend/ but thapp.json does not declare a backend.",
                    "backend",
                ));
            }
            let backend_source = backend_root
                .map(|root| {
                    let source = staging.join(format!("backend-{}", Uuid::new_v4()));
                    fs::rename(&root, &source).map(|_| source).map_err(|error| {
                        ThMiniAppPackageError::new(
                            ThMiniAppPackageErrorCode::InvalidPackage,
                            error.to_string(),
                        )
                    })
                })
                .transpose()?;
            let backend_package = match (manifest.backend.as_ref(), backend_source.as_deref()) {
                (Some(config), Some(root)) => {
                    let (files, size, digest) = inspect_backend_package(config, root, self.limits)?;
                    Some((root.to_path_buf(), files, size, digest))
                }
                (None, None) => None,
                _ => {
                    return Err(ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::InvalidManifest,
                        "The backend package does not match thapp.json.",
                        "backend",
                    ));
                }
            };
            let manifest_source = staging.join(TH_MINI_APP_PACKAGE_MANIFEST_FILE);
            self.store_manifest(&manifest_source, &manifest_digest)?;
            let frontend = self.store_tree(
                ThMiniAppArtifactKind::Frontend,
                frontend_source,
                frontend_digest,
                frontend_size,
                frontend_files,
            )?;
            let backend = backend_package
                .map(|(root, files, size, digest)| {
                    self.store_tree(ThMiniAppArtifactKind::Backend, root, digest, size, files)
                })
                .transpose()?;
            let app_revision = bind_th_mini_app_revision(
                1,
                &manifest_digest,
                frontend.reference.clone(),
                backend.as_ref().map(|artifact| artifact.reference.clone()),
            )?;
            Ok(ThMiniAppPreparedRevision {
                project_digest,
                revision: 1,
                manifest,
                manifest_digest,
                frontend,
                backend,
                app_revision,
            })
        })();
        let _ = fs::remove_dir_all(&staging);
        result
    }

    pub fn begin_store_ingest(
        &mut self,
        digest: &str,
        size_bytes: u64,
    ) -> Result<ThMiniAppStoreIngestStaging, ThMiniAppPackageError> {
        self.init()?;
        if !valid_digest(digest) {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "Package archive digest must be sha256:<64 lowercase hex characters>.",
            ));
        }
        if size_bytes == 0 {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "Package archive size must be a positive integer.",
            ));
        }
        if size_bytes > TH_MINI_APP_MAX_PACKAGE_BYTES {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::PackageTooLarge,
                format!("Package archive exceeds {TH_MINI_APP_MAX_PACKAGE_BYTES} bytes."),
            ));
        }
        let directory = self
            .root
            .join("staging")
            .join(format!("ingest-{}", Uuid::new_v4()));
        let project_directory = directory.join("project");
        fs::create_dir_all(&project_directory).map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
        restrict_path(&directory, 0o700)?;
        restrict_path(&project_directory, 0o700)?;
        Ok(ThMiniAppStoreIngestStaging {
            archive_path: directory.join("package.tar.gz"),
            directory,
            project_directory,
        })
    }

    pub fn ingest_staged_archive(
        &mut self,
        staging: ThMiniAppStoreIngestStaging,
        digest: &str,
        size_bytes: u64,
    ) -> Result<ThMiniAppStoreIngestResult, ThMiniAppPackageError> {
        self.init()?;
        if !valid_digest(digest) {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "Package archive digest must be sha256:<64 lowercase hex characters>.",
            ));
        }
        if size_bytes == 0 {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "Package archive size must be a positive integer.",
            ));
        }
        if size_bytes > TH_MINI_APP_MAX_PACKAGE_BYTES {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::PackageTooLarge,
                format!("Package archive exceeds {TH_MINI_APP_MAX_PACKAGE_BYTES} bytes."),
            ));
        }
        let archive_path = staging.archive_path.clone();
        let (actual_size, actual_digest) = file_size_and_digest(&archive_path)?;
        if actual_size > TH_MINI_APP_MAX_PACKAGE_BYTES {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::PackageTooLarge,
                format!("Package archive exceeds {TH_MINI_APP_MAX_PACKAGE_BYTES} bytes."),
            ));
        }
        if actual_size > size_bytes {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::InvalidPackage,
                format!("Package archive exceeds the declared {size_bytes} bytes."),
            ));
        }
        if actual_size != size_bytes {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::InvalidPackage,
                format!(
                    "Package archive contained {actual_size} bytes but declared {size_bytes} bytes."
                ),
            ));
        }
        if actual_digest != digest {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::InvalidPackage,
                format!(
                    "Package archive digest {actual_digest} does not match the declared {digest}."
                ),
            ));
        }
        assert_gzip_archive(&archive_path)?;
        let entries = inspect_store_archive(&archive_path, self.limits)?;
        extract_store_archive(
            &archive_path,
            &staging.project_directory,
            &entries,
            self.limits,
        )?;
        let project_directory = staging.project_directory.clone();
        let (manifest, manifest_digest) = read_project_manifest(&project_directory)?;
        if manifest.mini_app_id.is_none() || manifest.version.is_none() {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "Store packages must declare miniAppId and a canonical SemVer version in thapp.json.",
                TH_MINI_APP_PACKAGE_MANIFEST_FILE,
            ));
        }

        let frontend_root = project_entry(&project_directory, "frontend", true)?
            .expect("required frontend directory");
        let (frontend_files, frontend_size, frontend_digest) =
            inspect_frontend_package(&manifest, &frontend_root, self.limits)?;
        let backend_root =
            project_entry(&project_directory, "backend", manifest.backend.is_some())?;
        if manifest.backend.is_none() && backend_root.is_some() {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "The package contains backend/ but thapp.json does not declare a backend.",
                "backend",
            ));
        }
        let backend_package = match (manifest.backend.as_ref(), backend_root.as_deref()) {
            (Some(config), Some(root)) => {
                let (files, size, digest) = inspect_backend_package(config, root, self.limits)?;
                Some((root.to_path_buf(), files, size, digest))
            }
            (None, None) => None,
            _ => {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidManifest,
                    "The backend package does not match thapp.json.",
                    "backend",
                ));
            }
        };

        let manifest_source = project_directory.join(TH_MINI_APP_PACKAGE_MANIFEST_FILE);
        let project_digest = self.store_project(&project_directory)?;
        let stored_manifest = self.store_manifest(&manifest_source, &manifest_digest)?;
        let frontend = self.store_tree(
            ThMiniAppArtifactKind::Frontend,
            frontend_root,
            frontend_digest,
            frontend_size,
            frontend_files,
        )?;
        let backend = backend_package
            .map(|(root, files, size, digest)| {
                self.store_tree(ThMiniAppArtifactKind::Backend, root, digest, size, files)
            })
            .transpose()?;
        Ok(ThMiniAppStoreIngestResult {
            project_digest,
            manifest: stored_manifest,
            manifest_digest,
            frontend: frontend.reference,
            backend: backend.map(|artifact| artifact.reference),
        })
    }

    pub fn ingest_archive_bytes(
        &mut self,
        bytes: &[u8],
        digest: &str,
        size_bytes: u64,
    ) -> Result<ThMiniAppStoreIngestResult, ThMiniAppPackageError> {
        let staging = self.begin_store_ingest(digest, size_bytes)?;
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(staging.archive_path())
            .map_err(|error| {
                ThMiniAppPackageError::new(
                    ThMiniAppPackageErrorCode::InvalidPackage,
                    error.to_string(),
                )
            })?;
        output.write_all(bytes).map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
        output.flush().map_err(|error| {
            ThMiniAppPackageError::new(ThMiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
        drop(output);
        restrict_path(staging.archive_path(), 0o600)?;
        self.ingest_staged_archive(staging, digest, size_bytes)
    }

    pub fn read_artifact(
        &mut self,
        kind: ThMiniAppArtifactKind,
        digest: &str,
        verify: bool,
    ) -> Result<ThMiniAppStoredArtifact, ThMiniAppPackageError> {
        self.init()?;
        if !valid_digest(digest) {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "Package digest is invalid.",
                digest,
            ));
        }
        let root = self.package_dir(kind, digest);
        if !root.exists() {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidPackage,
                format!("Package {digest} does not exist."),
                digest,
            ));
        }
        let index_file = self.index_file(kind, digest);
        let mut artifact = if index_file.exists() {
            let index: StoredArtifactIndex =
                serde_json::from_slice(&fs::read(&index_file).map_err(|error| {
                    ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::InvalidPackage,
                        error.to_string(),
                        digest,
                    )
                })?)
                .map_err(|error| {
                    ThMiniAppPackageError::at(
                        ThMiniAppPackageErrorCode::InvalidPackage,
                        format!("Stored package metadata is invalid: {error}"),
                        digest,
                    )
                })?;
            if index.schema_version != ARTIFACT_INDEX_SCHEMA_VERSION
                || index.artifact.kind != kind
                || index.artifact.digest != digest
            {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidPackage,
                    "Stored package metadata is inconsistent.",
                    digest,
                ));
            }
            ThMiniAppStoredArtifact {
                reference: index.artifact,
                files: index.files,
                stored_at: index.stored_at,
                root: root.clone(),
            }
        } else {
            let (files, size_bytes, computed_digest) = inspect_tree(&root, self.limits)?;
            if computed_digest != digest {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidPackage,
                    "Stored package contents do not match their digest.",
                    digest,
                ));
            }
            let artifact = self.stored_artifact(
                root.clone(),
                ThMiniAppArtifactRef {
                    kind,
                    digest: computed_digest,
                    size_bytes,
                    file_count: files.len() as u64,
                },
                files,
            );
            self.write_index(&artifact)?;
            artifact
        };
        if verify {
            let (files, size_bytes, computed_digest) = inspect_tree(&root, self.limits)?;
            if computed_digest != artifact.reference.digest
                || size_bytes != artifact.reference.size_bytes
                || files.len() as u64 != artifact.reference.file_count
            {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::InvalidPackage,
                    "Stored package contents do not match their recorded artifact.",
                    digest,
                ));
            }
            artifact.files = files;
        }
        Ok(artifact)
    }

    pub fn verify_artifact(
        &mut self,
        kind: ThMiniAppArtifactKind,
        digest: &str,
    ) -> Result<ThMiniAppStoredArtifact, ThMiniAppPackageError> {
        self.read_artifact(kind, digest, true)
    }

    pub fn read_frontend_delivery(
        &mut self,
        manifest_digest: &str,
        digest: &str,
    ) -> Result<ThMiniAppFrontendDelivery, ThMiniAppPackageError> {
        let (manifest, _) = self.read_manifest(manifest_digest)?;
        let artifact = self.verify_artifact(ThMiniAppArtifactKind::Frontend, digest)?;
        require_entry(
            &artifact.files,
            &manifest.frontend.entry,
            ThMiniAppArtifactKind::Frontend,
        )?;
        for page in manifest.frontend.pages.as_deref().unwrap_or_default() {
            require_entry(&artifact.files, &page.path, ThMiniAppArtifactKind::Frontend)?;
        }
        Ok(ThMiniAppFrontendDelivery {
            reference: artifact.reference,
            entry: manifest.frontend.entry,
            files: artifact.files,
        })
    }

    pub fn read_frontend_file(
        &mut self,
        manifest_digest: &str,
        digest: &str,
        relative_path: &str,
    ) -> Result<ThMiniAppFrontendFile, ThMiniAppPackageError> {
        if !valid_relative_entry(relative_path) {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::UnsafePath,
                "Frontend delivery path must be a safe package-relative POSIX path.",
                relative_path,
            ));
        }
        let (manifest, _) = self.read_manifest(manifest_digest)?;
        let artifact = self.verify_artifact(ThMiniAppArtifactKind::Frontend, digest)?;
        require_entry(
            &artifact.files,
            &manifest.frontend.entry,
            ThMiniAppArtifactKind::Frontend,
        )?;
        for page in manifest.frontend.pages.as_deref().unwrap_or_default() {
            require_entry(&artifact.files, &page.path, ThMiniAppArtifactKind::Frontend)?;
        }
        let file = artifact
            .files
            .iter()
            .find(|entry| entry.path == relative_path)
            .ok_or_else(|| {
                ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::MissingEntry,
                    format!("Frontend file {relative_path} does not exist."),
                    relative_path,
                )
            })?;
        let absolute = artifact
            .root
            .join(relative_path.split('/').collect::<PathBuf>());
        let metadata = fs::symlink_metadata(&absolute).map_err(|error| {
            ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::MissingEntry,
                error.to_string(),
                relative_path,
            )
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if metadata.nlink() > 1 {
                return Err(ThMiniAppPackageError::at(
                    ThMiniAppPackageErrorCode::NonRegularFile,
                    "Frontend delivery only serves regular files.",
                    relative_path,
                ));
            }
        }
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::NonRegularFile,
                "Frontend delivery only serves regular files.",
                relative_path,
            ));
        }
        let bytes = fs::read(&absolute).map_err(|error| {
            ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidPackage,
                error.to_string(),
                relative_path,
            )
        })?;
        if bytes.len() as u64 != file.size_bytes || sha256_bytes(&bytes) != file.digest {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "Frontend file changed after artifact verification.",
                relative_path,
            ));
        }
        Ok(ThMiniAppFrontendFile {
            path: relative_path.to_string(),
            content_type: mime_guess::from_path(relative_path)
                .first_or_octet_stream()
                .essence_str()
                .to_string(),
            bytes,
            reference: artifact.reference,
        })
    }

    pub fn read_backend_package(
        &mut self,
        manifest_digest: &str,
        digest: &str,
    ) -> Result<ThMiniAppBackendPackage, ThMiniAppPackageError> {
        let (manifest, _) = self.read_manifest(manifest_digest)?;
        let tool_names = manifest
            .tools
            .into_iter()
            .flatten()
            .filter_map(|tool| match tool {
                ThMiniAppAgentTool::Backend { name, .. } => Some(name),
                _ => None,
            })
            .collect();
        let permission_mode = manifest.permission_mode.unwrap_or_default();
        let manifest = manifest.backend.ok_or_else(|| {
            ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::InvalidManifest,
                "The th-mini-app manifest does not declare a backend.",
            )
        })?;
        let artifact = self.verify_artifact(ThMiniAppArtifactKind::Backend, digest)?;
        let entry_path = artifact
            .root
            .join(manifest.runtime.entry.split('/').collect::<PathBuf>());
        if !entry_path.starts_with(&artifact.root)
            || !artifact
                .files
                .iter()
                .any(|file| file.path == manifest.runtime.entry)
        {
            return Err(ThMiniAppPackageError::at(
                ThMiniAppPackageErrorCode::MissingEntry,
                "Backend entry is missing.",
                &manifest.runtime.entry,
            ));
        }
        Ok(ThMiniAppBackendPackage {
            permission_mode,
            tool_names,
            artifact,
            manifest,
            entry_path,
        })
    }

    fn remove_private_data(&self, app_ids: &[String]) -> Result<(), ThMiniAppPackageError> {
        if app_ids.is_empty() {
            return Ok(());
        }
        if app_ids.len() > 1000 || app_ids.iter().any(String::is_empty) {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "Invalid app cleanup batch.",
            ));
        }
        let data = self.root.join("data");
        let apps = data.join("apps");
        let storage = self.root.join("storage");
        for directory in [&data, &apps, &storage] {
            match fs::symlink_metadata(directory) {
                Ok(metadata) if metadata.is_dir() => (),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
                _ => {
                    return Err(ThMiniAppPackageError::new(
                        ThMiniAppPackageErrorCode::UnsafePath,
                        "Invalid app data directory.",
                    ))
                }
            }
        }
        for app_id in app_ids {
            let name = hex::encode(Sha256::digest(app_id.as_bytes()));
            for result in [
                fs::remove_dir_all(apps.join(&name)),
                fs::remove_file(storage.join(format!("{name}.json"))),
            ] {
                if let Err(error) = result {
                    if error.kind() != std::io::ErrorKind::NotFound {
                        return Err(ThMiniAppPackageError::new(
                            ThMiniAppPackageErrorCode::InvalidPackage,
                            error.to_string(),
                        ));
                    }
                }
            }
        }
        Ok(())
    }

    /// Removes content-addressed packages that the authoritative node-agent
    /// index no longer references. The grace period protects a candidate that
    /// was just staged but whose revision transaction has not committed yet.
    pub fn collect_garbage(
        &mut self,
        input: ThMiniAppPackageGcInput,
    ) -> Result<ThMiniAppPackageGcResult, ThMiniAppPackageError> {
        if input.live_manifest_digests.len() > TH_MINI_APP_GC_MAX_DIGESTS
            || input.live_project_digests.len() > TH_MINI_APP_GC_MAX_DIGESTS
            || input.live_frontend_digests.len() > TH_MINI_APP_GC_MAX_DIGESTS
            || input.live_backend_digests.len() > TH_MINI_APP_GC_MAX_DIGESTS
        {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "TH App garbage collection has too many live digests.",
            ));
        }
        if input.minimum_age_ms > TH_MINI_APP_GC_MAX_MINIMUM_AGE_MS {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "TH App garbage collection grace period is too large.",
            ));
        }
        if input
            .live_manifest_digests
            .iter()
            .chain(input.live_frontend_digests.iter())
            .chain(input.live_project_digests.iter())
            .chain(input.live_backend_digests.iter())
            .any(|digest| !valid_digest(digest))
        {
            return Err(ThMiniAppPackageError::new(
                ThMiniAppPackageErrorCode::InvalidPackage,
                "TH App garbage collection live digests are invalid.",
            ));
        }
        self.init()?;
        self.remove_private_data(&input.deleted_app_ids)?;
        let now_ms = Utc::now().timestamp_millis();
        fn collect(
            directory: &Path,
            index_file: &dyn Fn(&str) -> PathBuf,
            live_digests: &[String],
            minimum_age_ms: u64,
            now_ms: i64,
        ) -> Result<(Vec<String>, u64), ThMiniAppPackageError> {
            let live: HashSet<&str> = live_digests.iter().map(String::as_str).collect();
            let mut removed = Vec::new();
            let mut skipped_recent = 0_u64;
            for entry in fs::read_dir(directory).map_err(|error| {
                ThMiniAppPackageError::new(
                    ThMiniAppPackageErrorCode::InvalidPackage,
                    error.to_string(),
                )
            })? {
                let entry = entry.map_err(|error| {
                    ThMiniAppPackageError::new(
                        ThMiniAppPackageErrorCode::InvalidPackage,
                        error.to_string(),
                    )
                })?;
                let file_type = entry.file_type().map_err(|error| {
                    ThMiniAppPackageError::new(
                        ThMiniAppPackageErrorCode::InvalidPackage,
                        error.to_string(),
                    )
                })?;
                let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                    continue;
                };
                if !file_type.is_dir()
                    || name.len() != 64
                    || !name
                        .bytes()
                        .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
                {
                    continue;
                }
                let digest = format!("sha256:{name}");
                if live.contains(digest.as_str()) {
                    continue;
                }
                let directory = entry.path();
                let index = index_file(&digest);
                let stored_at_ms = fs::read(&index)
                    .ok()
                    .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                    .and_then(|index| {
                        index
                            .get("storedAt")
                            .and_then(Value::as_str)
                            .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
                            .map(|value| value.timestamp_millis())
                    })
                    .or_else(|| {
                        fs::metadata(&directory)
                            .and_then(|metadata| metadata.modified())
                            .ok()
                            .and_then(|modified| {
                                modified.duration_since(std::time::UNIX_EPOCH).ok()
                            })
                            .map(|duration| duration.as_millis() as i64)
                    });
                let Some(stored_at_ms) = stored_at_ms else {
                    skipped_recent += 1;
                    continue;
                };
                if now_ms.saturating_sub(stored_at_ms) < minimum_age_ms as i64 {
                    skipped_recent += 1;
                    continue;
                }
                fs::remove_dir_all(&directory).map_err(|error| {
                    ThMiniAppPackageError::new(
                        ThMiniAppPackageErrorCode::InvalidPackage,
                        error.to_string(),
                    )
                })?;
                let _ = fs::remove_file(index);
                removed.push(digest);
            }
            removed.sort();
            Ok((removed, skipped_recent))
        }
        let (_, projects_skipped) = collect(
            &self.root.join("projects"),
            &|digest| {
                self.root
                    .join("index")
                    .join(format!("project-{}.json", &digest[7..]))
            },
            &input.live_project_digests,
            input.minimum_age_ms,
            now_ms,
        )?;
        let (removed_manifest_digests, manifest_skipped) = collect(
            &self.root.join("manifests"),
            &|digest| self.manifest_index_file(digest),
            &input.live_manifest_digests,
            input.minimum_age_ms,
            now_ms,
        )?;
        let (removed_frontend_digests, frontend_skipped) = collect(
            &self.root.join("frontend"),
            &|digest| self.index_file(ThMiniAppArtifactKind::Frontend, digest),
            &input.live_frontend_digests,
            input.minimum_age_ms,
            now_ms,
        )?;
        let (removed_backend_digests, backend_skipped) = collect(
            &self.root.join("backend"),
            &|digest| self.index_file(ThMiniAppArtifactKind::Backend, digest),
            &input.live_backend_digests,
            input.minimum_age_ms,
            now_ms,
        )?;
        Ok(ThMiniAppPackageGcResult {
            removed_manifest_digests,
            removed_frontend_digests,
            removed_backend_digests,
            skipped_recent: manifest_skipped
                .saturating_add(projects_skipped)
                .saturating_add(frontend_skipped)
                .saturating_add(backend_skipped),
        })
    }

    pub fn prepare_revision(
        &mut self,
        revision: u64,
        project_directory: impl AsRef<Path>,
    ) -> Result<ThMiniAppPreparedRevision, ThMiniAppPackageError> {
        let imported = self.import_project(project_directory)?;
        let app_revision = bind_th_mini_app_revision(
            revision,
            &imported.manifest_digest,
            imported.frontend.reference.clone(),
            imported
                .backend
                .as_ref()
                .map(|artifact| artifact.reference.clone()),
        )?;
        Ok(ThMiniAppPreparedRevision {
            revision,
            project_digest: imported.project_digest,
            manifest: imported.manifest,
            manifest_digest: imported.manifest_digest,
            frontend: imported.frontend,
            backend: imported.backend,
            app_revision,
        })
    }

    fn stored_artifact(
        &self,
        root: PathBuf,
        reference: ThMiniAppArtifactRef,
        files: Vec<ThMiniAppArtifactFile>,
    ) -> ThMiniAppStoredArtifact {
        ThMiniAppStoredArtifact {
            reference,
            files,
            stored_at: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
            root,
        }
    }
}

pub fn backend_method<'a>(
    manifest: &'a ThMiniAppBackendConfig,
    method_id: &str,
) -> Option<&'a ThMiniAppBackendMethod> {
    manifest
        .methods
        .iter()
        .find(|method| method.id == method_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn write_file(root: &Path, relative: &str, value: &str) {
        let file = root.join(relative);
        fs::create_dir_all(file.parent().expect("parent")).expect("create parent");
        fs::write(file, value).expect("write file");
    }

    fn project_source(root: &Path) -> PathBuf {
        write_file(root, "frontend/index.html", "<html></html>");
        write_file(root, "backend/index.js", "export const methods = {};");
        write_file(
            root,
            TH_MINI_APP_PACKAGE_MANIFEST_FILE,
            &json!({
                "schemaVersion": 1,
                "kind": "th-mini-app",
                "name": "Panel",
                "description": "Test panel",
                "frontend": {
                    "entry": "index.html",
                    "renderer": "web"
                },
                "backend": json!({
                    "runtime": {
                        "engine": "node",
                        "abiVersion": 1,
                        "entry": "index.js",
                        "node": { "versionRange": ">=24.0.0", "dependencies": [] }
                    },
                    "methods": [{
                        "id": "items.list",
                        "inputSchema": { "type": "object" },
                        "outputSchema": { "type": "array" },
                        "effect": "read",
                        "capabilities": [],
                        "idempotent": true,
                        "timeoutMs": 30000,
                        "maxOutputBytes": 1048576
                    }]
                })
            })
            .to_string(),
        );
        root.to_path_buf()
    }

    fn backend_config() -> Value {
        json!({
            "runtime": {
                "engine": "node",
                "abiVersion": 1,
                "entry": "index.js",
                "node": { "versionRange": ">=24.0.0", "dependencies": [] }
            },
            "methods": [{
                "id": "items.list",
                "inputSchema": { "type": "object" },
                "outputSchema": { "type": "array" },
                "effect": "read",
                "capabilities": [],
                "idempotent": true,
                "timeoutMs": 30000,
                "maxOutputBytes": 1048576
            }]
        })
    }

    #[test]
    fn managed_checkout_and_cleanup_are_isolated() {
        let root = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        project_source(project.path());
        write_file(project.path(), "src/source.ts", "original");
        let mut store = ThMiniAppPackageStore::new(root.path().join("store"));
        let digest = store
            .prepare_revision(1, project.path())
            .unwrap()
            .project_digest;
        project.close().unwrap();
        let checkout = store.checkout_project(&digest, root.path()).unwrap();
        assert_eq!(
            fs::read_to_string(checkout.join("src/source.ts")).unwrap(),
            "original"
        );
        write_file(&checkout, "src/source.ts", "edited");
        assert!(store.verify_project(&digest).is_ok());
        let name = hex::encode(Sha256::digest(b"removed"));
        let data = format!("data/apps/{name}/state");
        let storage = format!("storage/{name}.json");
        write_file(&store.root, &data, "private");
        write_file(&store.root, &storage, "{}");
        write_file(&store.root, "storage/other.json", "{}");
        let input = ThMiniAppPackageGcInput {
            deleted_app_ids: vec!["removed".into()],
            live_project_digests: vec![],
            live_manifest_digests: vec![],
            live_frontend_digests: vec![],
            live_backend_digests: vec![],
            minimum_age_ms: 0,
        };
        store.collect_garbage(input.clone()).unwrap();
        store.collect_garbage(input).unwrap();
        assert!(!store.root.join(data).exists());
        assert!(!store.root.join(storage).exists());
        assert!(store.root.join("storage/other.json").exists());
        assert!(store.verify_project(&digest).is_err());
        assert!(checkout.join("src/source.ts").exists());
    }

    #[test]
    fn icon_is_an_existing_project_relative_frontend_image() {
        let root = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        project_source(project.path());
        let mut store = ThMiniAppPackageStore::new(root.path().join("store"));
        let file = TH_MINI_APP_PACKAGE_MANIFEST_FILE;
        let mut manifest: Value =
            serde_json::from_slice(&fs::read(project.path().join(file)).unwrap()).unwrap();
        for invalid in [
            Value::Null,
            json!("https://example.test/icon.png"),
            json!("/icon.png"),
            json!("backend/icon.png"),
            json!("frontend/../icon.png"),
            json!("frontend/%2e%2e/icon.png"),
            json!("frontend/index.html"),
        ] {
            manifest["icon"] = invalid;
            assert_eq!(
                parse_manifest(manifest.clone()).unwrap_err().code,
                ThMiniAppPackageErrorCode::InvalidManifest
            );
        }
        let icon = "frontend/assets/icon.svg";
        manifest["icon"] = json!(icon);
        write_file(project.path(), file, &manifest.to_string());
        assert_eq!(
            store.prepare_revision(1, project.path()).unwrap_err().code,
            ThMiniAppPackageErrorCode::MissingEntry
        );
        write_file(project.path(), icon, "<svg/>");
        let prepared = store.prepare_revision(1, project.path()).unwrap();
        assert_eq!(prepared.manifest.icon.as_deref(), Some(icon));
    }

    #[test]
    fn prepares_frontend_and_backend_atomically() {
        let root = tempfile::tempdir().expect("tempdir");
        let project = tempfile::tempdir().expect("project");
        project_source(project.path());
        let mut store = ThMiniAppPackageStore::new(root.path().join("store"));
        let prepared = store.prepare_revision(1, project.path()).expect("prepared");
        assert_eq!(prepared.app_revision.revision, 1);
        assert_eq!(prepared.manifest.name, "Panel");
        assert_eq!(
            prepared.manifest_digest,
            prepared.app_revision.manifest_digest
        );
        assert_eq!(
            prepared.app_revision.frontend.kind,
            ThMiniAppArtifactKind::Frontend
        );
        assert_eq!(
            prepared
                .app_revision
                .backend
                .as_ref()
                .map(|value| value.kind),
            Some(ThMiniAppArtifactKind::Backend)
        );
    }

    #[test]
    fn rejects_unsafe_backend_entries_and_duplicate_methods() {
        let root = tempfile::tempdir().expect("backend");
        write_file(root.path(), "index.js", "export const methods = {};");
        let mut manifest = backend_config();
        manifest["runtime"]["entry"] = json!("../index.js");
        let error = parse_backend_config(manifest).expect_err("unsafe entry");
        assert_eq!(error.code, ThMiniAppPackageErrorCode::UnsafePath);

        let mut manifest = backend_config();
        let method = manifest["methods"][0].clone();
        manifest["methods"] = json!([method.clone(), method]);
        let error = parse_backend_config(manifest).expect_err("duplicate method");
        assert_eq!(error.code, ThMiniAppPackageErrorCode::DuplicateMethod);
    }

    #[test]
    fn frontend_page_catalog_is_reserved_without_changing_the_entry_contract() {
        let mut config = json!({
            "entry": "index.html",
            "renderer": "web",
            "pages": [
                { "path": "index.html" },
                { "path": "settings/index.html" }
            ]
        });
        let parsed = parse_frontend_config(config.clone()).expect("pages");
        assert_eq!(
            parsed.pages.expect("reserved pages")[1].path,
            "settings/index.html"
        );

        let mut duplicate = config.clone();
        duplicate["pages"] = json!([
            { "path": "index.html" },
            { "path": "index.html" }
        ]);
        assert_eq!(
            parse_frontend_config(duplicate)
                .expect_err("duplicate path")
                .code,
            ThMiniAppPackageErrorCode::InvalidManifest
        );

        config["pages"] = json!([{ "path": "settings/index.html" }]);
        assert_eq!(
            parse_frontend_config(config)
                .expect_err("missing entry page")
                .code,
            ThMiniAppPackageErrorCode::InvalidManifest
        );
    }

    #[test]
    fn shared_widget_and_agent_manifest_matrix_matches_node() {
        let fixture: Value = serde_json::from_slice(
            &fs::read(
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("tests/fixtures/th-mini-app-manifest-matrix.json"),
            )
            .expect("manifest matrix fixture"),
        )
        .expect("manifest matrix json");
        let base = fixture["base"].clone();
        assert_eq!(
            fixture["permissionCatalog"]["host"],
            json!(HOST_PERMISSIONS)
        );
        assert_eq!(
            fixture["permissionCatalog"]["backend"],
            json!(BACKEND_OPERATIONS)
        );
        let mut legacy = parse_manifest(base.clone()).expect("v0.0.85 manifest");
        assert_eq!(legacy.permission_mode, None);
        assert_eq!(
            legacy.effective_host_permissions(),
            [
                "session.read",
                "session.input",
                "session.send",
                "session.steer"
            ]
        );
        legacy.permission_mode = Some(ThMiniAppPermissionMode::Enforced);
        assert!(legacy.effective_host_permissions().is_empty());
        legacy.host = Some(ThMiniAppHostConfig {
            permissions: vec!["session.write".into()],
        });
        assert_eq!(
            legacy.effective_host_permissions(),
            ["session.input", "session.send", "session.steer"]
        );
        for mode in ["declarative", "enforced"] {
            for case in fixture["methodCases"].as_array().unwrap() {
                let mut value = base.clone();
                value["permissionMode"] = json!(mode);
                let method = value["backend"]["methods"][0].as_object_mut().unwrap();
                method.remove("capabilities");
                method.extend(case["declarations"].as_object().unwrap().clone());
                assert_eq!(parse_manifest(value).is_ok(), case["valid"], "{case}");
            }
        }
        for case in fixture["cases"].as_array().expect("manifest cases") {
            let patch = case["patch"].as_object().expect("manifest patch");
            let mut value = base.as_object().expect("manifest base").clone();
            for (key, item) in patch {
                value.insert(key.clone(), item.clone());
            }
            let result = parse_manifest(Value::Object(value));
            assert_eq!(
                result.is_ok(),
                case["valid"].as_bool().expect("case validity"),
                "{}: {:?}",
                case["name"].as_str().unwrap_or_default(),
                result
                    .err()
                    .map(|error| (error.code, error.message, error.path))
            );
        }
    }

    #[test]
    fn legacy_manifest_defaults_to_tab_and_keeps_widget_preferences_optional() {
        let mut value = backend_config();
        value["frontend"] = json!({ "entry": "index.html", "renderer": "web" });
        let manifest = parse_manifest(json!({
            "schemaVersion": 1,
            "kind": "th-mini-app",
            "name": "Legacy",
            "frontend": value["frontend"].clone(),
        }))
        .expect("legacy manifest");
        assert_eq!(manifest.frontend.surfaces, vec![ThMiniAppSurface::Tab]);
        assert!(manifest.frontend.widget.is_none());
        assert!(manifest.tools.is_none());

        let widget = parse_manifest(json!({
            "schemaVersion": 1,
            "kind": "th-mini-app",
            "name": "Widget",
            "frontend": {
                "entry": "index.html",
                "renderer": "web",
                "surfaces": ["widget"]
            }
        }))
        .expect("widget manifest");
        assert_eq!(widget.frontend.surfaces, vec![ThMiniAppSurface::Widget]);
        assert!(widget.frontend.widget.is_none());
    }

    #[test]
    fn parses_the_shared_full_stack_fixture() {
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../test/fixtures/th-mini-app-packages");
        let root = tempfile::tempdir().expect("tempdir");
        let mut store = ThMiniAppPackageStore::new(root.path().join("store"));
        let prepared = store.prepare_revision(4, &source).expect("shared fixture");
        let manifest = prepared.manifest.backend.expect("backend manifest");
        assert_eq!(manifest.methods.len(), 1);
        assert_eq!(manifest.methods[0].id, "workspace.read");
        let backend = prepared.backend.expect("backend");
        let package = store
            .read_backend_package(&prepared.manifest_digest, &backend.reference.digest)
            .expect("backend package");
        assert!(package.entry_path.ends_with("index.js"));
    }

    #[test]
    fn shared_store_archive_fixtures_ingest_with_node_parity() {
        let fixture_root =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures/th-mini-app-store");
        let cases: Value = serde_json::from_slice(
            &fs::read(fixture_root.join("cases.json")).expect("store fixture cases"),
        )
        .expect("store fixture cases json");

        for case in cases["valid"].as_array().expect("valid cases") {
            let file = case["file"].as_str().expect("valid fixture file");
            let bytes = fs::read(fixture_root.join(file)).expect("valid fixture bytes");
            let digest = sha256_bytes(&bytes);
            let temp = tempfile::tempdir().expect("tempdir");
            let mut store = ThMiniAppPackageStore::new(temp.path().join("store"));
            let result = store
                .ingest_archive_bytes(&bytes, &digest, bytes.len() as u64)
                .unwrap_or_else(|error| panic!("{file}: {error:?}"));
            assert_eq!(result.manifest.name, case["name"].as_str().unwrap());
            assert_eq!(
                result.manifest.mini_app_id.as_deref(),
                Some(case["miniAppId"].as_str().unwrap_or("store_fixture"))
            );
            assert_eq!(
                result.manifest.version.as_deref(),
                Some(case["version"].as_str().unwrap_or("1.2.3"))
            );
            assert!(result
                .manifest
                .frontend
                .surfaces
                .contains(&ThMiniAppSurface::Tab));
            assert_eq!(
                result.backend.is_some(),
                case["hasBackend"].as_bool().expect("has backend")
            );
            assert_eq!(
                store
                    .read_manifest(&result.manifest_digest)
                    .expect("stored manifest")
                    .0
                    .mini_app_id,
                result.manifest.mini_app_id
            );
            assert_eq!(
                store
                    .read_artifact(
                        ThMiniAppArtifactKind::Frontend,
                        &result.frontend.digest,
                        true
                    )
                    .expect("stored frontend")
                    .reference
                    .digest,
                result.frontend.digest
            );
            if let Some(backend) = &result.backend {
                assert_eq!(
                    store
                        .read_artifact(ThMiniAppArtifactKind::Backend, &backend.digest, true)
                        .expect("stored backend")
                        .reference
                        .digest,
                    backend.digest
                );
            }
            assert_eq!(
                fs::read_dir(temp.path().join("store").join("staging"))
                    .expect("staging")
                    .count(),
                0,
                "{file} left staging files behind"
            );
        }

        for case in cases["errors"].as_array().expect("error cases") {
            let file = case["file"].as_str().expect("error fixture file");
            let bytes = fs::read(fixture_root.join(file)).expect("error fixture bytes");
            let mut limits = ThMiniAppPackageLimits::default();
            if let Some(overrides) = case.get("limits").and_then(Value::as_object) {
                if let Some(value) = overrides.get("maxFiles").and_then(Value::as_u64) {
                    limits.max_files = value as usize;
                }
                if let Some(value) = overrides.get("maxFileBytes").and_then(Value::as_u64) {
                    limits.max_file_bytes = value;
                }
                if let Some(value) = overrides.get("maxTotalBytes").and_then(Value::as_u64) {
                    limits.max_total_bytes = value;
                }
            }
            let temp = tempfile::tempdir().expect("tempdir");
            let mut store = ThMiniAppPackageStore::with_limits(temp.path().join("store"), limits);
            let error = store
                .ingest_archive_bytes(&bytes, &sha256_bytes(&bytes), bytes.len() as u64)
                .expect_err(file);
            assert_eq!(
                error.code.as_str(),
                case["code"].as_str().unwrap(),
                "{file}"
            );
            assert_eq!(
                fs::read_dir(temp.path().join("store").join("staging"))
                    .expect("staging")
                    .count(),
                0,
                "{file} left staging files behind"
            );
        }

        for case in cases["mismatches"].as_array().expect("mismatch cases") {
            let file = case["file"].as_str().expect("mismatch fixture file");
            let bytes = fs::read(fixture_root.join(file)).expect("mismatch fixture bytes");
            let digest = case
                .get("digestOverride")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| sha256_bytes(&bytes));
            let adjustment = case
                .get("sizeAdjustment")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let size_bytes = (bytes.len() as i64 + adjustment) as u64;
            let temp = tempfile::tempdir().expect("tempdir");
            let mut store = ThMiniAppPackageStore::new(temp.path().join("store"));
            let error = store
                .ingest_archive_bytes(&bytes, &digest, size_bytes)
                .expect_err("mismatch must fail");
            assert_eq!(
                error.code.as_str(),
                case["code"].as_str().unwrap(),
                "{file} mismatch"
            );
        }
    }

    #[test]
    fn default_limits_match_the_shared_contract() {
        let limits = ThMiniAppPackageLimits::default();
        assert_eq!(limits.max_files, 10_000);
        assert_eq!(limits.max_file_bytes, 64 * 1024 * 1024);
        assert_eq!(limits.max_total_bytes, 512 * 1024 * 1024);
        let descriptor: ThMiniAppMethodDescriptor = serde_json::from_value(json!({
            "id": "defaults.check",
            "inputSchema": { "type": "object" },
            "outputSchema": { "type": "object" },
            "effect": "read"
        }))
        .expect("descriptor defaults");
        assert_eq!(
            descriptor.timeout_ms,
            controlled_instance_protocol::TH_MINI_APP_DEFAULT_TIMEOUT_MS
        );
        assert_eq!(
            descriptor.max_output_bytes,
            controlled_instance_protocol::TH_MINI_APP_DEFAULT_MAX_OUTPUT_BYTES
        );
    }
}
