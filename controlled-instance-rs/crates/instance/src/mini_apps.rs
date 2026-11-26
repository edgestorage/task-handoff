use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};

use chrono::{SecondsFormat, Utc};
use controlled_instance_core::atomic::write_json_atomic;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use thiserror::Error;
use uuid::Uuid;

pub const MINI_APP_PACKAGE_MANIFEST_FILE: &str = "mini-app.json";
pub const MINI_APP_PACKAGE_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MiniAppArtifactKind {
    Frontend,
    Instance,
}

impl MiniAppArtifactKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Frontend => "frontend",
            Self::Instance => "instance",
        }
    }
}

impl MiniAppPackageErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InvalidPackage => "invalid_package",
            Self::InvalidManifest => "invalid_manifest",
            Self::WrongPackageKind => "wrong_package_kind",
            Self::UnsafePath => "unsafe_path",
            Self::Symlink => "symlink",
            Self::NonRegularFile => "non_regular_file",
            Self::MissingEntry => "missing_entry",
            Self::TooManyFiles => "too_many_files",
            Self::FileTooLarge => "file_too_large",
            Self::PackageTooLarge => "package_too_large",
            Self::ContractMismatch => "contract_mismatch",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MiniAppPackageErrorCode {
    InvalidPackage,
    InvalidManifest,
    WrongPackageKind,
    UnsafePath,
    Symlink,
    NonRegularFile,
    MissingEntry,
    TooManyFiles,
    FileTooLarge,
    PackageTooLarge,
    ContractMismatch,
}

#[derive(Debug, Error)]
#[error("{message}")]
pub struct MiniAppPackageError {
    pub code: MiniAppPackageErrorCode,
    pub message: String,
    pub path: Option<String>,
}

impl MiniAppPackageError {
    fn new(code: MiniAppPackageErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            path: None,
        }
    }

    fn at(
        code: MiniAppPackageErrorCode,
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppScriptContract {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_schema: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_schema: Option<Map<String, Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppInstanceScript {
    pub id: String,
    pub entry: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_schema: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_schema: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_output_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppHostRequirements {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub safe_area: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_width: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_height: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppFrontendManifest {
    pub schema_version: u32,
    pub kind: MiniAppArtifactKind,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub entry: String,
    pub renderer: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<MiniAppHostRequirements>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capabilities: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scripts: Option<Vec<MiniAppScriptContract>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppInstanceManifest {
    pub schema_version: u32,
    pub kind: MiniAppArtifactKind,
    pub scripts: Vec<MiniAppInstanceScript>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppArtifactRef {
    pub kind: MiniAppArtifactKind,
    pub digest: String,
    pub manifest_digest: String,
    pub size_bytes: u64,
    pub file_count: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppAppRevision {
    pub revision: u64,
    pub frontend: MiniAppArtifactRef,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance: Option<MiniAppArtifactRef>,
}

#[derive(Debug, Clone)]
pub enum MiniAppPackageManifest {
    Frontend(MiniAppFrontendManifest),
    Instance(MiniAppInstanceManifest),
}

impl MiniAppPackageManifest {
    pub fn as_frontend(&self) -> Option<&MiniAppFrontendManifest> {
        match self {
            Self::Frontend(manifest) => Some(manifest),
            Self::Instance(_) => None,
        }
    }

    pub fn as_instance(&self) -> Option<&MiniAppInstanceManifest> {
        match self {
            Self::Frontend(_) => None,
            Self::Instance(manifest) => Some(manifest),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniAppArtifactFile {
    pub path: String,
    pub size_bytes: u64,
    pub digest: String,
}

#[derive(Debug, Clone)]
pub struct MiniAppStoredArtifact {
    pub reference: MiniAppArtifactRef,
    pub manifest: MiniAppPackageManifest,
    pub files: Vec<MiniAppArtifactFile>,
    pub stored_at: String,
    /// Absolute private directory. Never expose this through a public API.
    pub root: PathBuf,
}

#[derive(Debug, Clone)]
pub struct MiniAppPreparedRevision {
    pub revision: u64,
    pub frontend: MiniAppStoredArtifact,
    pub instance: Option<MiniAppStoredArtifact>,
    pub app_revision: MiniAppAppRevision,
}

#[derive(Debug, Clone)]
pub struct MiniAppInstanceScriptSource {
    pub artifact: MiniAppStoredArtifact,
    pub script: MiniAppInstanceScript,
    pub entry_path: PathBuf,
}

#[derive(Debug, Clone, Copy)]
pub enum MiniAppPackageSource<'a> {
    Directory(&'a Path),
    Digest(&'a str),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniAppFrontendDelivery {
    #[serde(rename = "ref")]
    pub reference: MiniAppArtifactRef,
    pub entry: String,
    pub files: Vec<MiniAppArtifactFile>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MiniAppFrontendFile {
    pub path: String,
    pub content_type: String,
    pub bytes: Vec<u8>,
    pub reference: MiniAppArtifactRef,
}

const MINI_APP_GC_DEFAULT_MINIMUM_AGE_MS: u64 = 10 * 60 * 1_000;
const MINI_APP_GC_MAX_MINIMUM_AGE_MS: u64 = 7 * 24 * 60 * 60 * 1_000;
const MINI_APP_GC_MAX_DIGESTS: usize = 100_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppPackageGcInput {
    pub live_frontend_digests: Vec<String>,
    pub live_instance_digests: Vec<String>,
    #[serde(default = "default_gc_minimum_age_ms")]
    pub minimum_age_ms: u64,
}

fn default_gc_minimum_age_ms() -> u64 {
    MINI_APP_GC_DEFAULT_MINIMUM_AGE_MS
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniAppPackageGcResult {
    pub removed_frontend_digests: Vec<String>,
    pub removed_instance_digests: Vec<String>,
    pub skipped_recent: u64,
}

#[derive(Debug, Clone, Copy)]
pub struct MiniAppPackageLimits {
    pub max_files: usize,
    pub max_file_bytes: u64,
    pub max_total_bytes: u64,
    pub max_path_length: usize,
}

impl Default for MiniAppPackageLimits {
    fn default() -> Self {
        Self {
            max_files: 10_000,
            max_file_bytes: 64 * 1024 * 1024,
            max_total_bytes: 512 * 1024 * 1024,
            max_path_length: 1_024,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredArtifactIndex {
    schema_version: u32,
    artifact: MiniAppArtifactRef,
    manifest: Value,
    files: Vec<MiniAppArtifactFile>,
    stored_at: String,
}

const ARTIFACT_INDEX_SCHEMA_VERSION: u32 = 1;

fn sha256_bytes(bytes: &[u8]) -> String {
    format!("sha256:{}", hex::encode(Sha256::digest(bytes)))
}

fn package_digest(files: &[MiniAppArtifactFile]) -> String {
    let mut hash = Sha256::new();
    hash.update(b"task-handoff:mini-app-package:v1\0");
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

pub fn canonical_mini_app_json(value: &Value) -> String {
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

fn valid_script_id(value: &str) -> bool {
    let mut chars = value.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    value.len() <= 80
        && (first.is_ascii_lowercase() || first.is_ascii_digit())
        && chars.all(|character| {
            character.is_ascii_lowercase()
                || character.is_ascii_digit()
                || matches!(character, '.' | '_' | '-')
        })
}

fn safe_relative_path(
    root: &Path,
    candidate: &Path,
    limits: MiniAppPackageLimits,
) -> Result<String, MiniAppPackageError> {
    let relative = candidate.strip_prefix(root).map_err(|_| {
        MiniAppPackageError::new(
            MiniAppPackageErrorCode::UnsafePath,
            "Package entry escapes its root.",
        )
    })?;
    let mut parts = Vec::new();
    for component in relative.components() {
        let Component::Normal(value) = component else {
            return Err(MiniAppPackageError::new(
                MiniAppPackageErrorCode::UnsafePath,
                "Package path contains an absolute, current, or parent segment.",
            ));
        };
        let value = value.to_str().ok_or_else(|| {
            MiniAppPackageError::new(
                MiniAppPackageErrorCode::UnsafePath,
                "Package path is not valid UTF-8.",
            )
        })?;
        if value.is_empty() || value.contains('\0') || value.contains('\\') {
            return Err(MiniAppPackageError::at(
                MiniAppPackageErrorCode::UnsafePath,
                "Package path is empty or uses unsupported separators.",
                value,
            ));
        }
        parts.push(value);
    }
    let value = parts.join("/");
    if value.is_empty() || value.len() > limits.max_path_length {
        return Err(MiniAppPackageError::new(
            MiniAppPackageErrorCode::UnsafePath,
            "Package path is empty or too long.",
        ));
    }
    Ok(value)
}

fn assert_source_directory(source: &Path) -> Result<PathBuf, MiniAppPackageError> {
    let metadata = fs::symlink_metadata(source).map_err(|error| {
        MiniAppPackageError::new(
            MiniAppPackageErrorCode::InvalidPackage,
            format!("Package source is unavailable: {error}"),
        )
    })?;
    if metadata.file_type().is_symlink() {
        return Err(MiniAppPackageError::new(
            MiniAppPackageErrorCode::Symlink,
            "Package source must not be a symbolic link.",
        ));
    }
    if !metadata.is_dir() {
        return Err(MiniAppPackageError::new(
            MiniAppPackageErrorCode::InvalidPackage,
            "Package source must be a directory.",
        ));
    }
    fs::canonicalize(source).map_err(|error| {
        MiniAppPackageError::new(
            MiniAppPackageErrorCode::InvalidPackage,
            format!("Package source is unavailable: {error}"),
        )
    })
}

fn sorted_entries(directory: &Path) -> Result<Vec<fs::DirEntry>, MiniAppPackageError> {
    let mut entries = fs::read_dir(directory)
        .map_err(|error| {
            MiniAppPackageError::new(MiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| {
            MiniAppPackageError::new(MiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
    entries.sort_by_key(|entry| entry.file_name());
    Ok(entries)
}

fn copy_tree(
    root: &Path,
    target: &Path,
    limits: MiniAppPackageLimits,
) -> Result<(), MiniAppPackageError> {
    fn copy_directory(
        root: &Path,
        source_directory: &Path,
        target_directory: &Path,
        limits: MiniAppPackageLimits,
        file_count: &mut usize,
        total_bytes: &mut u64,
    ) -> Result<(), MiniAppPackageError> {
        for entry in sorted_entries(source_directory)? {
            let source = entry.path();
            let relative = safe_relative_path(root, &source, limits)?;
            let target_path = target_directory.join(entry.file_name());
            let metadata = fs::symlink_metadata(&source).map_err(|error| {
                MiniAppPackageError::at(
                    MiniAppPackageErrorCode::InvalidPackage,
                    error.to_string(),
                    &relative,
                )
            })?;
            if metadata.file_type().is_symlink() {
                return Err(MiniAppPackageError::at(
                    MiniAppPackageErrorCode::Symlink,
                    "Packages must not contain symbolic links.",
                    relative,
                ));
            }
            if metadata.is_dir() {
                fs::create_dir_all(&target_path).map_err(|error| {
                    MiniAppPackageError::at(
                        MiniAppPackageErrorCode::InvalidPackage,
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
                    return Err(MiniAppPackageError::at(
                        MiniAppPackageErrorCode::NonRegularFile,
                        "Packages must not contain hard links.",
                        relative,
                    ));
                }
            }
            if !metadata.is_file() {
                return Err(MiniAppPackageError::at(
                    MiniAppPackageErrorCode::NonRegularFile,
                    "Packages may contain only regular files and directories.",
                    relative,
                ));
            }
            *file_count += 1;
            if *file_count > limits.max_files {
                return Err(MiniAppPackageError::new(
                    MiniAppPackageErrorCode::TooManyFiles,
                    format!("Package contains more than {} files.", limits.max_files),
                ));
            }
            if metadata.len() > limits.max_file_bytes {
                return Err(MiniAppPackageError::at(
                    MiniAppPackageErrorCode::FileTooLarge,
                    format!("Package file exceeds {} bytes.", limits.max_file_bytes),
                    relative,
                ));
            }
            *total_bytes = total_bytes.saturating_add(metadata.len());
            if *total_bytes > limits.max_total_bytes {
                return Err(MiniAppPackageError::at(
                    MiniAppPackageErrorCode::PackageTooLarge,
                    format!("Package exceeds {} bytes.", limits.max_total_bytes),
                    relative,
                ));
            }
            fs::copy(&source, &target_path).map_err(|error| {
                MiniAppPackageError::at(
                    MiniAppPackageErrorCode::InvalidPackage,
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
    limits: MiniAppPackageLimits,
) -> Result<(Vec<MiniAppArtifactFile>, u64, String), MiniAppPackageError> {
    fn visit(
        root: &Path,
        directory: &Path,
        limits: MiniAppPackageLimits,
        files: &mut Vec<MiniAppArtifactFile>,
        total_bytes: &mut u64,
    ) -> Result<(), MiniAppPackageError> {
        for entry in sorted_entries(directory)? {
            let absolute = entry.path();
            let relative = safe_relative_path(root, &absolute, limits)?;
            let metadata = fs::symlink_metadata(&absolute).map_err(|error| {
                MiniAppPackageError::at(
                    MiniAppPackageErrorCode::InvalidPackage,
                    error.to_string(),
                    &relative,
                )
            })?;
            if metadata.file_type().is_symlink() {
                return Err(MiniAppPackageError::at(
                    MiniAppPackageErrorCode::Symlink,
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
                    return Err(MiniAppPackageError::at(
                        MiniAppPackageErrorCode::NonRegularFile,
                        "Packages must not contain hard links.",
                        relative,
                    ));
                }
            }
            if !metadata.is_file() {
                return Err(MiniAppPackageError::at(
                    MiniAppPackageErrorCode::NonRegularFile,
                    "Packages may contain only regular files and directories.",
                    relative,
                ));
            }
            if files.len() >= limits.max_files {
                return Err(MiniAppPackageError::new(
                    MiniAppPackageErrorCode::TooManyFiles,
                    format!("Package contains more than {} files.", limits.max_files),
                ));
            }
            if metadata.len() > limits.max_file_bytes {
                return Err(MiniAppPackageError::at(
                    MiniAppPackageErrorCode::FileTooLarge,
                    format!("Package file exceeds {} bytes.", limits.max_file_bytes),
                    relative,
                ));
            }
            *total_bytes = total_bytes.saturating_add(metadata.len());
            if *total_bytes > limits.max_total_bytes {
                return Err(MiniAppPackageError::at(
                    MiniAppPackageErrorCode::PackageTooLarge,
                    format!("Package exceeds {} bytes.", limits.max_total_bytes),
                    relative,
                ));
            }
            let bytes = fs::read(&absolute).map_err(|error| {
                MiniAppPackageError::at(
                    MiniAppPackageErrorCode::InvalidPackage,
                    error.to_string(),
                    &relative,
                )
            })?;
            files.push(MiniAppArtifactFile {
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

fn parse_frontend_manifest(value: Value) -> Result<MiniAppFrontendManifest, MiniAppPackageError> {
    let manifest: MiniAppFrontendManifest = serde_json::from_value(value).map_err(|error| {
        MiniAppPackageError::at(
            MiniAppPackageErrorCode::InvalidManifest,
            error.to_string(),
            MINI_APP_PACKAGE_MANIFEST_FILE,
        )
    })?;
    if manifest.schema_version != MINI_APP_PACKAGE_SCHEMA_VERSION
        || manifest.kind != MiniAppArtifactKind::Frontend
    {
        return Err(MiniAppPackageError::at(
            MiniAppPackageErrorCode::WrongPackageKind,
            "Expected a frontend package manifest.",
            MINI_APP_PACKAGE_MANIFEST_FILE,
        ));
    }
    if manifest.renderer != "web" || manifest.name.trim().is_empty() || manifest.name.len() > 120 {
        return Err(MiniAppPackageError::at(
            MiniAppPackageErrorCode::InvalidManifest,
            "Frontend manifest has an invalid renderer or name.",
            MINI_APP_PACKAGE_MANIFEST_FILE,
        ));
    }
    Ok(manifest)
}

fn parse_instance_manifest(value: Value) -> Result<MiniAppInstanceManifest, MiniAppPackageError> {
    let manifest: MiniAppInstanceManifest = serde_json::from_value(value).map_err(|error| {
        MiniAppPackageError::at(
            MiniAppPackageErrorCode::InvalidManifest,
            error.to_string(),
            MINI_APP_PACKAGE_MANIFEST_FILE,
        )
    })?;
    if manifest.schema_version != MINI_APP_PACKAGE_SCHEMA_VERSION
        || manifest.kind != MiniAppArtifactKind::Instance
    {
        return Err(MiniAppPackageError::at(
            MiniAppPackageErrorCode::WrongPackageKind,
            "Expected an instance package manifest.",
            MINI_APP_PACKAGE_MANIFEST_FILE,
        ));
    }
    let mut ids = HashSet::new();
    for script in &manifest.scripts {
        if !valid_script_id(&script.id) || !ids.insert(script.id.clone()) {
            return Err(MiniAppPackageError::at(
                MiniAppPackageErrorCode::InvalidManifest,
                format!("Invalid or duplicate instance script ID {}.", script.id),
                MINI_APP_PACKAGE_MANIFEST_FILE,
            ));
        }
    }
    Ok(manifest)
}

fn read_manifest(
    root: &Path,
    kind: MiniAppArtifactKind,
) -> Result<MiniAppPackageManifest, MiniAppPackageError> {
    let manifest_path = root.join(MINI_APP_PACKAGE_MANIFEST_FILE);
    let metadata = fs::symlink_metadata(&manifest_path).map_err(|_| {
        MiniAppPackageError::at(
            MiniAppPackageErrorCode::InvalidManifest,
            format!("Package must contain a regular {MINI_APP_PACKAGE_MANIFEST_FILE}."),
            MINI_APP_PACKAGE_MANIFEST_FILE,
        )
    })?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(MiniAppPackageError::at(
            MiniAppPackageErrorCode::InvalidManifest,
            format!("Package must contain a regular {MINI_APP_PACKAGE_MANIFEST_FILE}."),
            MINI_APP_PACKAGE_MANIFEST_FILE,
        ));
    }
    let bytes = fs::read(&manifest_path).map_err(|error| {
        MiniAppPackageError::at(
            MiniAppPackageErrorCode::InvalidManifest,
            error.to_string(),
            MINI_APP_PACKAGE_MANIFEST_FILE,
        )
    })?;
    let value: Value = serde_json::from_slice(&bytes).map_err(|error| {
        MiniAppPackageError::at(
            MiniAppPackageErrorCode::InvalidManifest,
            error.to_string(),
            MINI_APP_PACKAGE_MANIFEST_FILE,
        )
    })?;
    let observed_kind = value.get("kind").and_then(Value::as_str);
    if observed_kind != Some(kind.as_str()) {
        return Err(MiniAppPackageError::at(
            MiniAppPackageErrorCode::WrongPackageKind,
            format!(
                "Expected a {} package, received {}.",
                kind.as_str(),
                observed_kind.unwrap_or("unknown")
            ),
            MINI_APP_PACKAGE_MANIFEST_FILE,
        ));
    }
    match kind {
        MiniAppArtifactKind::Frontend => Ok(MiniAppPackageManifest::Frontend(
            parse_frontend_manifest(value)?,
        )),
        MiniAppArtifactKind::Instance => Ok(MiniAppPackageManifest::Instance(
            parse_instance_manifest(value)?,
        )),
    }
}

fn require_entry(
    files: &[MiniAppArtifactFile],
    entry: &str,
    kind: MiniAppArtifactKind,
    label: &str,
) -> Result<(), MiniAppPackageError> {
    if !files.iter().any(|file| file.path == entry) {
        return Err(MiniAppPackageError::at(
            MiniAppPackageErrorCode::MissingEntry,
            format!(
                "{label} entry {entry} is missing from the {} package.",
                kind.as_str()
            ),
            entry,
        ));
    }
    Ok(())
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
        && !value.as_bytes().get(1).is_some_and(|byte| *byte == b':')
}

fn inspect_package(
    root: &Path,
    kind: MiniAppArtifactKind,
    limits: MiniAppPackageLimits,
) -> Result<
    (
        MiniAppPackageManifest,
        Vec<MiniAppArtifactFile>,
        u64,
        String,
        String,
    ),
    MiniAppPackageError,
> {
    let manifest = read_manifest(root, kind)?;
    let (files, size_bytes, digest) = inspect_tree(root, limits)?;
    match &manifest {
        MiniAppPackageManifest::Frontend(frontend) => {
            if !valid_relative_entry(&frontend.entry)
                || !frontend.entry.to_ascii_lowercase().ends_with(".html")
                    && !frontend.entry.to_ascii_lowercase().ends_with(".htm")
                    && !frontend.entry.to_ascii_lowercase().ends_with(".xhtml")
            {
                return Err(MiniAppPackageError::at(
                    MiniAppPackageErrorCode::InvalidManifest,
                    "Frontend entry must be an HTML document.",
                    &frontend.entry,
                ));
            }
            require_entry(&files, &frontend.entry, kind, "Frontend")?;
        }
        MiniAppPackageManifest::Instance(instance) => {
            for script in &instance.scripts {
                if !valid_relative_entry(&script.entry) {
                    return Err(MiniAppPackageError::at(
                        MiniAppPackageErrorCode::UnsafePath,
                        "Script entry must be a safe package-relative path.",
                        &script.entry,
                    ));
                }
                require_entry(
                    &files,
                    &script.entry,
                    kind,
                    &format!("Script {}", script.id),
                )?;
            }
        }
    }
    let manifest_value = match &manifest {
        MiniAppPackageManifest::Frontend(value) => serde_json::to_value(value),
        MiniAppPackageManifest::Instance(value) => serde_json::to_value(value),
    }
    .map_err(|error| {
        MiniAppPackageError::new(MiniAppPackageErrorCode::InvalidManifest, error.to_string())
    })?;
    let manifest_digest = sha256_bytes(canonical_mini_app_json(&manifest_value).as_bytes());
    Ok((manifest, files, size_bytes, digest, manifest_digest))
}

fn contract_value(value: &Option<Map<String, Value>>) -> Option<String> {
    value
        .as_ref()
        .map(|value| canonical_mini_app_json(&Value::Object(value.clone())))
}

pub fn mini_app_script_contract_issues(
    frontend: &MiniAppFrontendManifest,
    instance: Option<&MiniAppInstanceManifest>,
) -> Vec<MiniAppPackageError> {
    let mut issues = Vec::new();
    let mut declared = HashSet::new();
    let implemented: BTreeMap<_, _> = instance
        .map(|manifest| {
            manifest
                .scripts
                .iter()
                .map(|script| (script.id.as_str(), script))
                .collect()
        })
        .unwrap_or_default();
    for script in frontend.scripts.as_deref().unwrap_or(&[]) {
        if !declared.insert(script.id.as_str()) {
            issues.push(MiniAppPackageError::at(
                MiniAppPackageErrorCode::ContractMismatch,
                format!("Frontend declares script {} more than once.", script.id),
                MINI_APP_PACKAGE_MANIFEST_FILE,
            ));
            continue;
        }
        let Some(target) = implemented.get(script.id.as_str()) else {
            issues.push(MiniAppPackageError::at(
                MiniAppPackageErrorCode::ContractMismatch,
                format!(
                    "Frontend declares script {}, but the instance package does not implement it.",
                    script.id
                ),
                MINI_APP_PACKAGE_MANIFEST_FILE,
            ));
            continue;
        };
        if contract_value(&script.input_schema) != contract_value(&target.input_schema)
            || contract_value(&script.output_schema) != contract_value(&target.output_schema)
        {
            issues.push(MiniAppPackageError::at(
                MiniAppPackageErrorCode::ContractMismatch,
                format!(
                    "Frontend and instance contracts differ for script {}.",
                    script.id
                ),
                MINI_APP_PACKAGE_MANIFEST_FILE,
            ));
        }
    }
    issues
}

pub fn assert_mini_app_script_contracts(
    frontend: &MiniAppFrontendManifest,
    instance: Option<&MiniAppInstanceManifest>,
) -> Result<(), MiniAppPackageError> {
    let issues = mini_app_script_contract_issues(frontend, instance);
    if let Some(first) = issues.into_iter().next() {
        return Err(first);
    }
    Ok(())
}

pub fn bind_mini_app_revision(
    revision: u64,
    frontend: MiniAppArtifactRef,
    instance: Option<MiniAppArtifactRef>,
) -> Result<MiniAppAppRevision, MiniAppPackageError> {
    if revision == 0
        || frontend.kind != MiniAppArtifactKind::Frontend
        || !valid_digest(&frontend.digest)
        || !valid_digest(&frontend.manifest_digest)
        || instance.as_ref().is_some_and(|value| {
            value.kind != MiniAppArtifactKind::Instance
                || !valid_digest(&value.digest)
                || !valid_digest(&value.manifest_digest)
        })
    {
        return Err(MiniAppPackageError::new(
            MiniAppPackageErrorCode::InvalidPackage,
            "App revision must bind a frontend artifact and an optional instance artifact with valid digests.",
        ));
    }
    Ok(MiniAppAppRevision {
        revision,
        frontend,
        instance,
    })
}

fn restrict_path(path: &Path, mode: u32) -> Result<(), MiniAppPackageError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).map_err(|error| {
            MiniAppPackageError::new(MiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
    }
    #[cfg(not(unix))]
    let _ = (path, mode);
    Ok(())
}

pub struct MiniAppPackageStore {
    root: PathBuf,
    limits: MiniAppPackageLimits,
    initialized: bool,
}

impl MiniAppPackageStore {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            limits: MiniAppPackageLimits::default(),
            initialized: false,
        }
    }

    pub fn with_limits(root: impl Into<PathBuf>, limits: MiniAppPackageLimits) -> Self {
        Self {
            root: root.into(),
            limits,
            initialized: false,
        }
    }

    pub fn limits(&self) -> MiniAppPackageLimits {
        self.limits
    }

    fn init(&mut self) -> Result<(), MiniAppPackageError> {
        if self.initialized {
            return Ok(());
        }
        for directory in [
            self.root.clone(),
            self.root.join("frontend"),
            self.root.join("instance"),
            self.root.join("index").join("frontend"),
            self.root.join("index").join("instance"),
            self.root.join("staging"),
        ] {
            fs::create_dir_all(&directory).map_err(|error| {
                MiniAppPackageError::new(MiniAppPackageErrorCode::InvalidPackage, error.to_string())
            })?;
            restrict_path(&directory, 0o700)?;
        }
        let staging = self.root.join("staging");
        for entry in fs::read_dir(&staging).map_err(|error| {
            MiniAppPackageError::new(MiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })? {
            let entry = entry.map_err(|error| {
                MiniAppPackageError::new(MiniAppPackageErrorCode::InvalidPackage, error.to_string())
            })?;
            let _ = fs::remove_dir_all(entry.path());
        }
        self.initialized = true;
        Ok(())
    }

    fn package_dir(&self, kind: MiniAppArtifactKind, digest: &str) -> PathBuf {
        self.root
            .join(kind.as_str())
            .join(digest.trim_start_matches("sha256:"))
    }

    fn index_file(&self, kind: MiniAppArtifactKind, digest: &str) -> PathBuf {
        self.root
            .join("index")
            .join(kind.as_str())
            .join(format!("{}.json", digest.trim_start_matches("sha256:")))
    }

    fn write_index(&self, artifact: &MiniAppStoredArtifact) -> Result<(), MiniAppPackageError> {
        let manifest = match &artifact.manifest {
            MiniAppPackageManifest::Frontend(value) => serde_json::to_value(value),
            MiniAppPackageManifest::Instance(value) => serde_json::to_value(value),
        }
        .map_err(|error| {
            MiniAppPackageError::new(MiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
        let index = StoredArtifactIndex {
            schema_version: ARTIFACT_INDEX_SCHEMA_VERSION,
            artifact: artifact.reference.clone(),
            manifest,
            files: artifact.files.clone(),
            stored_at: artifact.stored_at.clone(),
        };
        write_json_atomic(
            &self.index_file(artifact.reference.kind, &artifact.reference.digest),
            &index,
            Some(0o600),
        )
        .map_err(|error| {
            MiniAppPackageError::new(MiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })
    }

    pub fn import_directory(
        &mut self,
        kind: MiniAppArtifactKind,
        source: impl AsRef<Path>,
    ) -> Result<MiniAppStoredArtifact, MiniAppPackageError> {
        self.init()?;
        let source = assert_source_directory(source.as_ref())?;
        let staging = self
            .root
            .join("staging")
            .join(format!("import-{}", Uuid::new_v4()));
        fs::create_dir_all(&staging).map_err(|error| {
            MiniAppPackageError::new(MiniAppPackageErrorCode::InvalidPackage, error.to_string())
        })?;
        let result = (|| {
            copy_tree(&source, &staging, self.limits)?;
            let (manifest, files, size_bytes, digest, manifest_digest) =
                inspect_package(&staging, kind, self.limits)?;
            let reference = MiniAppArtifactRef {
                kind,
                digest,
                manifest_digest,
                size_bytes,
                file_count: files.len() as u64,
            };
            let destination = self.package_dir(kind, &reference.digest);
            if destination.exists() {
                fs::remove_dir_all(&staging).ok();
                return self.verify_artifact(kind, &reference.digest);
            }
            fs::create_dir_all(destination.parent().unwrap_or(&self.root)).map_err(|error| {
                MiniAppPackageError::new(MiniAppPackageErrorCode::InvalidPackage, error.to_string())
            })?;
            fs::rename(&staging, &destination).map_err(|error| {
                MiniAppPackageError::new(MiniAppPackageErrorCode::InvalidPackage, error.to_string())
            })?;
            let artifact = MiniAppStoredArtifact {
                reference,
                manifest,
                files,
                stored_at: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
                root: destination.clone(),
            };
            if let Err(error) = self.write_index(&artifact) {
                fs::remove_dir_all(&destination).ok();
                return Err(error);
            }
            Ok(artifact)
        })();
        if result.is_err() {
            fs::remove_dir_all(&staging).ok();
        }
        result
    }

    pub fn read_artifact(
        &mut self,
        kind: MiniAppArtifactKind,
        digest: &str,
        verify: bool,
    ) -> Result<MiniAppStoredArtifact, MiniAppPackageError> {
        self.init()?;
        if !valid_digest(digest) {
            return Err(MiniAppPackageError::new(
                MiniAppPackageErrorCode::InvalidPackage,
                "Artifact digest is invalid.",
            ));
        }
        let expected_digest = digest;
        let root = self.package_dir(kind, expected_digest);
        if !root.exists() {
            return Err(MiniAppPackageError::new(
                MiniAppPackageErrorCode::InvalidPackage,
                format!("Package {expected_digest} does not exist."),
            ));
        }
        let index_file = self.index_file(kind, expected_digest);
        let mut artifact = None;
        if index_file.exists() {
            let raw = fs::read(&index_file).map_err(|error| {
                MiniAppPackageError::new(MiniAppPackageErrorCode::InvalidPackage, error.to_string())
            })?;
            let index: StoredArtifactIndex = serde_json::from_slice(&raw).map_err(|error| {
                MiniAppPackageError::new(
                    MiniAppPackageErrorCode::InvalidPackage,
                    format!("Stored package metadata is invalid: {error}"),
                )
            })?;
            if index.schema_version != ARTIFACT_INDEX_SCHEMA_VERSION
                || index.artifact.kind != kind
                || index.artifact.digest != expected_digest
            {
                return Err(MiniAppPackageError::new(
                    MiniAppPackageErrorCode::InvalidPackage,
                    "Artifact index does not match its path.",
                ));
            }
            let manifest = match kind {
                MiniAppArtifactKind::Frontend => {
                    MiniAppPackageManifest::Frontend(parse_frontend_manifest(index.manifest)?)
                }
                MiniAppArtifactKind::Instance => {
                    MiniAppPackageManifest::Instance(parse_instance_manifest(index.manifest)?)
                }
            };
            artifact = Some(MiniAppStoredArtifact {
                reference: index.artifact,
                manifest,
                files: index.files,
                stored_at: index.stored_at,
                root: root.clone(),
            });
        }
        let mut artifact = match artifact {
            Some(artifact) => artifact,
            None => {
                let (manifest, files, size_bytes, computed_digest, manifest_digest) =
                    inspect_package(&root, kind, self.limits)?;
                let reference = MiniAppArtifactRef {
                    kind,
                    digest: computed_digest,
                    manifest_digest,
                    size_bytes,
                    file_count: files.len() as u64,
                };
                if reference.digest != expected_digest {
                    return Err(MiniAppPackageError::new(
                        MiniAppPackageErrorCode::InvalidPackage,
                        "Stored package contents do not match their digest.",
                    ));
                }
                let artifact = MiniAppStoredArtifact {
                    reference,
                    manifest,
                    files,
                    stored_at: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
                    root: root.clone(),
                };
                self.write_index(&artifact)?;
                artifact
            }
        };
        if verify {
            let (manifest, files, size_bytes, digest, manifest_digest) =
                inspect_package(&root, kind, self.limits)?;
            if digest != artifact.reference.digest
                || manifest_digest != artifact.reference.manifest_digest
                || size_bytes != artifact.reference.size_bytes
                || files.len() as u64 != artifact.reference.file_count
            {
                return Err(MiniAppPackageError::new(
                    MiniAppPackageErrorCode::InvalidPackage,
                    "Stored package contents do not match their recorded artifact.",
                ));
            }
            artifact.manifest = manifest;
            artifact.files = files;
        }
        Ok(artifact)
    }

    pub fn verify_artifact(
        &mut self,
        kind: MiniAppArtifactKind,
        digest: &str,
    ) -> Result<MiniAppStoredArtifact, MiniAppPackageError> {
        self.read_artifact(kind, digest, true)
    }

    pub fn read_frontend_delivery(
        &mut self,
        digest: &str,
    ) -> Result<MiniAppFrontendDelivery, MiniAppPackageError> {
        let artifact = self.verify_artifact(MiniAppArtifactKind::Frontend, digest)?;
        let frontend = artifact.manifest.as_frontend().ok_or_else(|| {
            MiniAppPackageError::new(
                MiniAppPackageErrorCode::InvalidManifest,
                "Artifact is not a frontend package.",
            )
        })?;
        Ok(MiniAppFrontendDelivery {
            reference: artifact.reference,
            entry: frontend.entry.clone(),
            files: artifact.files,
        })
    }

    pub fn read_frontend_file(
        &mut self,
        digest: &str,
        relative_path: &str,
    ) -> Result<MiniAppFrontendFile, MiniAppPackageError> {
        if !valid_relative_entry(relative_path) {
            return Err(MiniAppPackageError::at(
                MiniAppPackageErrorCode::UnsafePath,
                "Frontend delivery path must be a safe package-relative POSIX path.",
                relative_path,
            ));
        }
        let artifact = self.verify_artifact(MiniAppArtifactKind::Frontend, digest)?;
        let file = artifact
            .files
            .iter()
            .find(|entry| entry.path == relative_path)
            .ok_or_else(|| {
                MiniAppPackageError::at(
                    MiniAppPackageErrorCode::MissingEntry,
                    format!("Frontend file {relative_path} does not exist."),
                    relative_path,
                )
            })?;
        let absolute = artifact.root.join(relative_path);
        let metadata = fs::symlink_metadata(&absolute).map_err(|error| {
            MiniAppPackageError::at(
                MiniAppPackageErrorCode::MissingEntry,
                error.to_string(),
                relative_path,
            )
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if metadata.nlink() > 1 {
                return Err(MiniAppPackageError::at(
                    MiniAppPackageErrorCode::NonRegularFile,
                    "Frontend delivery only serves regular files.",
                    relative_path,
                ));
            }
        }
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(MiniAppPackageError::at(
                MiniAppPackageErrorCode::NonRegularFile,
                "Frontend delivery only serves regular files.",
                relative_path,
            ));
        }
        let bytes = fs::read(&absolute).map_err(|error| {
            MiniAppPackageError::at(
                MiniAppPackageErrorCode::InvalidPackage,
                error.to_string(),
                relative_path,
            )
        })?;
        if bytes.len() as u64 != file.size_bytes || sha256_bytes(&bytes) != file.digest {
            return Err(MiniAppPackageError::at(
                MiniAppPackageErrorCode::InvalidPackage,
                "Frontend file changed after artifact verification.",
                relative_path,
            ));
        }
        Ok(MiniAppFrontendFile {
            path: relative_path.to_string(),
            content_type: mime_guess::from_path(relative_path)
                .first_or_octet_stream()
                .essence_str()
                .to_string(),
            bytes,
            reference: artifact.reference,
        })
    }

    pub fn read_instance_script(
        &mut self,
        digest: &str,
        script_id: &str,
    ) -> Result<MiniAppInstanceScriptSource, MiniAppPackageError> {
        let artifact = self.verify_artifact(MiniAppArtifactKind::Instance, digest)?;
        let instance = artifact.manifest.as_instance().ok_or_else(|| {
            MiniAppPackageError::new(
                MiniAppPackageErrorCode::InvalidManifest,
                "Artifact is not an instance package.",
            )
        })?;
        let script = instance
            .scripts
            .iter()
            .find(|script| script.id == script_id)
            .cloned()
            .ok_or_else(|| {
                MiniAppPackageError::at(
                    MiniAppPackageErrorCode::MissingEntry,
                    format!("Instance package does not declare script {script_id}."),
                    script_id,
                )
            })?;
        let entry_path = script
            .entry
            .split('/')
            .fold(artifact.root.clone(), |path, segment| path.join(segment));
        if !entry_path.starts_with(&artifact.root)
            || !artifact.files.iter().any(|file| file.path == script.entry)
        {
            return Err(MiniAppPackageError::at(
                MiniAppPackageErrorCode::MissingEntry,
                format!("Instance script {script_id} entry is missing."),
                &script.entry,
            ));
        }
        Ok(MiniAppInstanceScriptSource {
            artifact,
            script,
            entry_path,
        })
    }

    /// Removes content-addressed packages that the authoritative node-agent
    /// index no longer references. The grace period protects a candidate that
    /// was just staged but whose revision transaction has not committed yet.
    pub fn collect_garbage(
        &mut self,
        input: MiniAppPackageGcInput,
    ) -> Result<MiniAppPackageGcResult, MiniAppPackageError> {
        if input.live_frontend_digests.len() > MINI_APP_GC_MAX_DIGESTS
            || input.live_instance_digests.len() > MINI_APP_GC_MAX_DIGESTS
        {
            return Err(MiniAppPackageError::new(
                MiniAppPackageErrorCode::InvalidPackage,
                "Mini-app garbage collection has too many live digests.",
            ));
        }
        if input.minimum_age_ms > MINI_APP_GC_MAX_MINIMUM_AGE_MS {
            return Err(MiniAppPackageError::new(
                MiniAppPackageErrorCode::InvalidPackage,
                "Mini-app garbage collection grace period is too large.",
            ));
        }
        if input
            .live_frontend_digests
            .iter()
            .chain(input.live_instance_digests.iter())
            .any(|digest| !valid_digest(digest))
        {
            return Err(MiniAppPackageError::new(
                MiniAppPackageErrorCode::InvalidPackage,
                "Mini-app garbage collection live digests are invalid.",
            ));
        }
        self.init()?;
        let now_ms = Utc::now().timestamp_millis();
        let collect = |kind: MiniAppArtifactKind,
                       live_digests: &[String]|
         -> Result<(Vec<String>, u64), MiniAppPackageError> {
            let live: HashSet<&str> = live_digests.iter().map(String::as_str).collect();
            let root = self.root.join(kind.as_str());
            let mut removed = Vec::new();
            let mut skipped_recent = 0_u64;
            let entries = fs::read_dir(&root).map_err(|error| {
                MiniAppPackageError::new(MiniAppPackageErrorCode::InvalidPackage, error.to_string())
            })?;
            for entry in entries {
                let entry = entry.map_err(|error| {
                    MiniAppPackageError::new(
                        MiniAppPackageErrorCode::InvalidPackage,
                        error.to_string(),
                    )
                })?;
                let file_type = entry.file_type().map_err(|error| {
                    MiniAppPackageError::new(
                        MiniAppPackageErrorCode::InvalidPackage,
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
                let index = self.index_file(kind, &digest);
                let stored_at_ms = fs::read(&index)
                    .ok()
                    .and_then(|bytes| serde_json::from_slice::<StoredArtifactIndex>(&bytes).ok())
                    .and_then(|index| chrono::DateTime::parse_from_rfc3339(&index.stored_at).ok())
                    .map(|value| value.timestamp_millis())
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
                if now_ms.saturating_sub(stored_at_ms) < input.minimum_age_ms as i64 {
                    skipped_recent += 1;
                    continue;
                }
                fs::remove_dir_all(&directory).map_err(|error| {
                    MiniAppPackageError::new(
                        MiniAppPackageErrorCode::InvalidPackage,
                        error.to_string(),
                    )
                })?;
                let _ = fs::remove_file(index);
                removed.push(digest);
            }
            removed.sort();
            Ok((removed, skipped_recent))
        };
        let (removed_frontend_digests, frontend_skipped) =
            collect(MiniAppArtifactKind::Frontend, &input.live_frontend_digests)?;
        let (removed_instance_digests, instance_skipped) =
            collect(MiniAppArtifactKind::Instance, &input.live_instance_digests)?;
        Ok(MiniAppPackageGcResult {
            removed_frontend_digests,
            removed_instance_digests,
            skipped_recent: frontend_skipped.saturating_add(instance_skipped),
        })
    }

    /// Store both artifacts and validate the cross-package script contract. The
    /// caller still owns the authoritative revision transaction in node-agent.
    pub fn prepare_revision(
        &mut self,
        revision: u64,
        frontend_dir: impl AsRef<Path>,
        instance_dir: Option<&Path>,
    ) -> Result<MiniAppPreparedRevision, MiniAppPackageError> {
        self.prepare_revision_from_sources(
            revision,
            MiniAppPackageSource::Directory(frontend_dir.as_ref()),
            instance_dir.map(MiniAppPackageSource::Directory),
        )
    }

    pub fn prepare_revision_from_sources(
        &mut self,
        revision: u64,
        frontend_source: MiniAppPackageSource<'_>,
        instance_source: Option<MiniAppPackageSource<'_>>,
    ) -> Result<MiniAppPreparedRevision, MiniAppPackageError> {
        let frontend = match frontend_source {
            MiniAppPackageSource::Directory(directory) => {
                self.import_directory(MiniAppArtifactKind::Frontend, directory)?
            }
            MiniAppPackageSource::Digest(digest) => {
                self.read_artifact(MiniAppArtifactKind::Frontend, digest, true)?
            }
        };
        let instance = match instance_source {
            Some(MiniAppPackageSource::Directory(directory)) => {
                Some(self.import_directory(MiniAppArtifactKind::Instance, directory)?)
            }
            Some(MiniAppPackageSource::Digest(digest)) => {
                Some(self.read_artifact(MiniAppArtifactKind::Instance, digest, true)?)
            }
            None => None,
        };
        let frontend_manifest = frontend
            .manifest
            .as_frontend()
            .expect("frontend import returns frontend manifest");
        let instance_manifest = instance
            .as_ref()
            .and_then(|artifact| artifact.manifest.as_instance());
        assert_mini_app_script_contracts(frontend_manifest, instance_manifest)?;
        let app_revision = bind_mini_app_revision(
            revision,
            frontend.reference.clone(),
            instance.as_ref().map(|artifact| artifact.reference.clone()),
        )?;
        Ok(MiniAppPreparedRevision {
            revision,
            frontend,
            instance,
            app_revision,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_file(root: &Path, relative: &str, value: &str) {
        let file = root.join(relative);
        fs::create_dir_all(file.parent().expect("parent")).expect("create parent");
        fs::write(file, value).expect("write file");
    }

    fn frontend_source(root: &Path, scripts: Value) -> PathBuf {
        let manifest = serde_json::json!({
            "schemaVersion": 1,
            "kind": "frontend",
            "name": "Workspace panel",
            "entry": "index.html",
            "renderer": "web",
            "scripts": scripts,
        });
        write_file(
            root,
            MINI_APP_PACKAGE_MANIFEST_FILE,
            &serde_json::to_string(&manifest).unwrap(),
        );
        write_file(root, "index.html", "<!doctype html><div id=\"app\"></div>");
        write_file(
            root,
            "assets/app.js",
            "document.querySelector('#app').textContent = 'workspace';",
        );
        write_file(root, "assets/style.css", "#app { color: #111; }");
        root.to_path_buf()
    }

    fn instance_source(root: &Path, scripts: Value) -> PathBuf {
        let manifest = serde_json::json!({
            "schemaVersion": 1,
            "kind": "instance",
            "scripts": scripts,
        });
        write_file(
            root,
            MINI_APP_PACKAGE_MANIFEST_FILE,
            &serde_json::to_string(&manifest).unwrap(),
        );
        write_file(
            root,
            "scripts/run-checks.js",
            "export async function run(input) { return { ok: Boolean(input.profile) }; }",
        );
        root.to_path_buf()
    }

    fn script_contract() -> Value {
        serde_json::json!({
            "id": "run-checks",
            "inputSchema": { "type": "object", "properties": { "profile": { "type": "string" } }, "required": ["profile"] },
            "outputSchema": { "type": "object", "properties": { "ok": { "type": "boolean" } }, "required": ["ok"] },
        })
    }

    fn instance_script_contract() -> Value {
        serde_json::json!({
            "id": "run-checks",
            "entry": "scripts/run-checks.js",
            "inputSchema": { "type": "object", "properties": { "profile": { "type": "string" } }, "required": ["profile"] },
            "outputSchema": { "type": "object", "properties": { "ok": { "type": "boolean" } }, "required": ["ok"] },
        })
    }

    #[test]
    fn packages_are_stored_and_verified_independently() {
        let temp = tempfile::tempdir().expect("tempdir");
        let frontend_dir = temp.path().join("frontend-src");
        let instance_dir = temp.path().join("instance-src");
        frontend_source(&frontend_dir, serde_json::json!([script_contract()]));
        instance_source(
            &instance_dir,
            serde_json::json!([instance_script_contract()]),
        );
        let mut store = MiniAppPackageStore::new(temp.path().join("store"));
        let frontend = store
            .import_directory(MiniAppArtifactKind::Frontend, &frontend_dir)
            .expect("frontend");
        let instance = store
            .import_directory(MiniAppArtifactKind::Instance, &instance_dir)
            .expect("instance");
        assert_eq!(frontend.reference.kind, MiniAppArtifactKind::Frontend);
        assert_eq!(instance.reference.kind, MiniAppArtifactKind::Instance);
        assert!(frontend.reference.digest.starts_with("sha256:"));
        assert_ne!(frontend.reference.digest, instance.reference.digest);
        assert_eq!(
            store
                .verify_artifact(MiniAppArtifactKind::Frontend, &frontend.reference.digest)
                .expect("verify frontend")
                .reference
                .digest,
            frontend.reference.digest
        );
        assert_eq!(
            store
                .verify_artifact(MiniAppArtifactKind::Instance, &instance.reference.digest)
                .expect("verify instance")
                .reference
                .digest,
            instance.reference.digest
        );
    }

    #[test]
    fn prepare_revision_binds_two_artifacts_and_rejects_contract_mismatch() {
        let temp = tempfile::tempdir().expect("tempdir");
        let frontend_dir = temp.path().join("frontend-src");
        let instance_dir = temp.path().join("instance-src");
        frontend_source(&frontend_dir, serde_json::json!([script_contract()]));
        instance_source(
            &instance_dir,
            serde_json::json!([instance_script_contract()]),
        );
        let mut store = MiniAppPackageStore::new(temp.path().join("store"));
        let prepared = store
            .prepare_revision(7, &frontend_dir, Some(&instance_dir))
            .expect("prepared");
        assert_eq!(prepared.app_revision.revision, 7);
        assert_eq!(
            prepared.app_revision.frontend.digest,
            prepared.frontend.reference.digest
        );
        assert_eq!(
            prepared.app_revision.instance.expect("instance").digest,
            prepared.instance.expect("instance").reference.digest
        );

        let mismatch_dir = temp.path().join("instance-mismatch");
        instance_source(
            &mismatch_dir,
            serde_json::json!([{ "id": "other", "entry": "scripts/run-checks.js" }]),
        );
        let error = store
            .prepare_revision(8, &frontend_dir, Some(&mismatch_dir))
            .expect_err("contract mismatch");
        assert_eq!(error.code, MiniAppPackageErrorCode::ContractMismatch);
    }

    #[test]
    fn explicit_none_instance_source_removes_the_instance_artifact() {
        let temp = tempfile::tempdir().expect("tempdir");
        let frontend_dir = temp.path().join("frontend-src");
        frontend_source(&frontend_dir, serde_json::json!([]));
        let mut store = MiniAppPackageStore::new(temp.path().join("store"));
        let prepared = store
            .prepare_revision_from_sources(2, MiniAppPackageSource::Directory(&frontend_dir), None)
            .expect("prepared without an instance artifact");
        assert!(prepared.instance.is_none());
        assert!(prepared.app_revision.instance.is_none());
    }

    #[test]
    fn tampering_and_symlinks_are_rejected() {
        let temp = tempfile::tempdir().expect("tempdir");
        let source = frontend_source(&temp.path().join("frontend-src"), serde_json::json!([]));
        let mut store = MiniAppPackageStore::new(temp.path().join("store"));
        let stored = store
            .import_directory(MiniAppArtifactKind::Frontend, &source)
            .expect("import");
        fs::write(stored.root.join("assets/app.js"), "tampered").expect("tamper");
        let error = store
            .verify_artifact(MiniAppArtifactKind::Frontend, &stored.reference.digest)
            .expect_err("tamper");
        assert_eq!(error.code, MiniAppPackageErrorCode::InvalidPackage);

        #[cfg(unix)]
        {
            let symlink_dir = temp.path().join("symlink-src");
            frontend_source(&symlink_dir, serde_json::json!([]));
            std::os::unix::fs::symlink(
                symlink_dir.join("index.html"),
                symlink_dir.join("linked.html"),
            )
            .expect("symlink");
            let error = store
                .import_directory(MiniAppArtifactKind::Frontend, &symlink_dir)
                .expect_err("symlink");
            assert_eq!(error.code, MiniAppPackageErrorCode::Symlink);
        }
    }

    #[test]
    fn limits_and_wrong_kind_are_rejected() {
        let temp = tempfile::tempdir().expect("tempdir");
        let source = frontend_source(&temp.path().join("frontend-src"), serde_json::json!([]));
        let mut store = MiniAppPackageStore::with_limits(
            temp.path().join("store"),
            MiniAppPackageLimits {
                max_files: 1,
                ..MiniAppPackageLimits::default()
            },
        );
        let error = store
            .import_directory(MiniAppArtifactKind::Frontend, &source)
            .expect_err("limit");
        assert_eq!(error.code, MiniAppPackageErrorCode::TooManyFiles);

        let mut store = MiniAppPackageStore::new(temp.path().join("store-2"));
        let error = store
            .import_directory(MiniAppArtifactKind::Instance, &source)
            .expect_err("wrong kind");
        assert_eq!(error.code, MiniAppPackageErrorCode::WrongPackageKind);
    }

    #[test]
    fn shared_fixtures_match_the_node_artifact_references() {
        let fixture_root =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures/mini-app-packages");
        let temp = tempfile::tempdir().expect("tempdir");
        let mut store = MiniAppPackageStore::new(temp.path().join("store"));
        let prepared = store
            .prepare_revision(
                11,
                fixture_root.join("frontend"),
                Some(&fixture_root.join("instance")),
            )
            .expect("prepared fixture revision");

        assert_eq!(
            prepared.frontend.reference.digest,
            "sha256:07e23bdfabd21762fbee8b1fcb236fa32981e897543672846b24146faba51590"
        );
        assert_eq!(
            prepared.frontend.reference.manifest_digest,
            "sha256:0c3689c7d64774db808545efac8625a163e4af4026d195e145700b822c199aba"
        );
        assert_eq!(prepared.frontend.reference.size_bytes, 1010);
        assert_eq!(prepared.frontend.reference.file_count, 4);
        assert_eq!(
            prepared
                .instance
                .as_ref()
                .expect("instance")
                .reference
                .digest,
            "sha256:503f6c2c7ec33982357b709231bfbb55c11bf024218fcf0aef7ca9e4a1fcaa03"
        );
        assert_eq!(
            prepared
                .instance
                .as_ref()
                .expect("instance")
                .reference
                .manifest_digest,
            "sha256:2d36ad962bfff765653e4344877eb28ef588451818c072f9133cb9eaaa1679e9"
        );
        assert_eq!(
            prepared
                .instance
                .as_ref()
                .expect("instance")
                .reference
                .size_bytes,
            592
        );
        assert_eq!(
            prepared
                .instance
                .as_ref()
                .expect("instance")
                .reference
                .file_count,
            2
        );
        assert_eq!(prepared.app_revision.revision, 11);
    }

    #[test]
    fn private_storage_layout_and_error_codes_match_the_shared_contract() {
        let contract: Value = serde_json::from_str(include_str!(
            "../../../../test/fixtures/mini-app-contracts/private-boundary.json"
        ))
        .expect("shared mini-app contract");
        let fixture_root =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures/mini-app-packages");
        let temp = tempfile::tempdir().expect("tempdir");
        let storage_root = temp
            .path()
            .join(contract["storage"]["root"].as_str().expect("storage root"));
        let mut store = MiniAppPackageStore::new(&storage_root);
        let prepared = store
            .prepare_revision(
                1,
                fixture_root.join("frontend"),
                Some(&fixture_root.join("instance")),
            )
            .expect("prepared fixture revision");
        let frontend_hash = prepared
            .frontend
            .reference
            .digest
            .trim_start_matches("sha256:");
        let instance_hash = prepared
            .instance
            .as_ref()
            .expect("instance package")
            .reference
            .digest
            .trim_start_matches("sha256:");
        for (key, hash) in [
            ("frontend", frontend_hash),
            ("instance", instance_hash),
            ("frontendIndex", frontend_hash),
            ("instanceIndex", instance_hash),
        ] {
            let relative = contract["storage"][key]
                .as_str()
                .expect("storage template")
                .replace("<sha256-hex>", hash);
            assert!(storage_root.join(relative).exists(), "{key}");
        }
        let staging = contract["storage"]["staging"].as_str().expect("staging");
        assert!(storage_root.join(staging).exists());
        assert!(!serde_json::to_string(&prepared.app_revision)
            .expect("serialize App revision")
            .contains(storage_root.to_str().expect("storage path")));
        assert!(!storage_root.join("instance").join(frontend_hash).exists());
        assert!(!storage_root.join("frontend").join(instance_hash).exists());

        let mut rust_codes = vec![
            MiniAppPackageErrorCode::InvalidPackage,
            MiniAppPackageErrorCode::InvalidManifest,
            MiniAppPackageErrorCode::WrongPackageKind,
            MiniAppPackageErrorCode::UnsafePath,
            MiniAppPackageErrorCode::Symlink,
            MiniAppPackageErrorCode::NonRegularFile,
            MiniAppPackageErrorCode::MissingEntry,
            MiniAppPackageErrorCode::TooManyFiles,
            MiniAppPackageErrorCode::FileTooLarge,
            MiniAppPackageErrorCode::PackageTooLarge,
            MiniAppPackageErrorCode::ContractMismatch,
        ]
        .into_iter()
        .map(MiniAppPackageErrorCode::as_str)
        .collect::<Vec<_>>();
        rust_codes.sort_unstable();
        let mut contract_codes = contract["errors"]["package"]
            .as_array()
            .expect("package error codes")
            .iter()
            .map(|code| code.as_str().expect("error code"))
            .collect::<Vec<_>>();
        contract_codes.sort_unstable();
        assert_eq!(rust_codes, contract_codes);
    }

    #[test]
    fn frontend_delivery_exposes_only_verified_regular_frontend_files() {
        let fixture_root =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures/mini-app-packages");
        let temp = tempfile::tempdir().expect("tempdir");
        let mut store = MiniAppPackageStore::new(temp.path().join("store"));
        let prepared = store
            .prepare_revision(
                12,
                fixture_root.join("frontend"),
                Some(&fixture_root.join("instance")),
            )
            .expect("prepared fixture revision");

        let delivery = store
            .read_frontend_delivery(&prepared.frontend.reference.digest)
            .expect("delivery");
        assert_eq!(delivery.entry, "index.html");
        assert_eq!(
            delivery
                .files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            vec![
                "assets/app.js",
                "assets/style.css",
                "index.html",
                "mini-app.json"
            ]
        );
        let html = store
            .read_frontend_file(&prepared.frontend.reference.digest, "index.html")
            .expect("html");
        assert_eq!(html.content_type, "text/html");
        assert!(String::from_utf8_lossy(&html.bytes).starts_with("<!doctype html>"));
        assert_eq!(html.reference.digest, prepared.frontend.reference.digest);
        assert_eq!(
            store
                .read_frontend_file(
                    &prepared.frontend.reference.digest,
                    "../instance/scripts/run-checks.js"
                )
                .expect_err("unsafe path")
                .code,
            MiniAppPackageErrorCode::UnsafePath
        );
        assert_eq!(
            store
                .read_frontend_file(&prepared.frontend.reference.digest, "missing.js")
                .expect_err("missing")
                .code,
            MiniAppPackageErrorCode::MissingEntry
        );
        assert_eq!(
            store
                .read_frontend_file(
                    prepared
                        .instance
                        .as_ref()
                        .expect("instance")
                        .reference
                        .digest
                        .as_str(),
                    "scripts/run-checks.js"
                )
                .expect_err("instance is not frontend delivery")
                .code,
            MiniAppPackageErrorCode::InvalidPackage
        );

        fs::write(prepared.frontend.root.join("index.html"), "tampered").expect("tamper");
        assert_eq!(
            store
                .read_frontend_file(&prepared.frontend.reference.digest, "index.html")
                .expect_err("tampered")
                .code,
            MiniAppPackageErrorCode::InvalidPackage
        );
    }

    fn set_stored_at(root: &Path, kind: MiniAppArtifactKind, digest: &str, stored_at: &str) {
        let index = root
            .join("index")
            .join(kind.as_str())
            .join(format!("{}.json", digest.trim_start_matches("sha256:")));
        let mut value: Value =
            serde_json::from_slice(&fs::read(&index).expect("read index")).expect("parse index");
        value["storedAt"] = serde_json::json!(stored_at);
        fs::write(index, serde_json::to_vec(&value).expect("serialize index"))
            .expect("write index");
    }

    #[test]
    fn garbage_collection_keeps_live_references_and_removes_only_aged_orphans() {
        let temp = tempfile::tempdir().expect("tempdir");
        let mut store = MiniAppPackageStore::new(temp.path().join("store"));

        let live_frontend_dir = temp.path().join("live-frontend");
        frontend_source(&live_frontend_dir, serde_json::json!([]));
        let live_frontend = store
            .import_directory(MiniAppArtifactKind::Frontend, &live_frontend_dir)
            .expect("live frontend");
        let live_instance_dir = temp.path().join("live-instance");
        instance_source(&live_instance_dir, serde_json::json!([]));
        let live_instance = store
            .import_directory(MiniAppArtifactKind::Instance, &live_instance_dir)
            .expect("live instance");

        let old_frontend_dir = temp.path().join("old-frontend");
        frontend_source(&old_frontend_dir, serde_json::json!([]));
        write_file(
            &old_frontend_dir,
            "index.html",
            "<!doctype html><div>old</div>",
        );
        let old_frontend = store
            .import_directory(MiniAppArtifactKind::Frontend, &old_frontend_dir)
            .expect("old frontend");
        let old_instance_dir = temp.path().join("old-instance");
        instance_source(&old_instance_dir, serde_json::json!([]));
        write_file(
            &old_instance_dir,
            "scripts/old.js",
            "export const old = true;",
        );
        let old_instance = store
            .import_directory(MiniAppArtifactKind::Instance, &old_instance_dir)
            .expect("old instance");

        let recent_frontend_dir = temp.path().join("recent-frontend");
        frontend_source(&recent_frontend_dir, serde_json::json!([]));
        write_file(
            &recent_frontend_dir,
            "index.html",
            "<!doctype html><div>recent</div>",
        );
        let recent_frontend = store
            .import_directory(MiniAppArtifactKind::Frontend, &recent_frontend_dir)
            .expect("recent frontend");

        for artifact in [&live_frontend, &live_instance, &old_frontend, &old_instance] {
            set_stored_at(
                &store.root,
                artifact.reference.kind,
                &artifact.reference.digest,
                "2026-11-20T00:00:00.000Z",
            );
        }

        let result = store
            .collect_garbage(MiniAppPackageGcInput {
                live_frontend_digests: vec![live_frontend.reference.digest.clone()],
                live_instance_digests: vec![live_instance.reference.digest.clone()],
                minimum_age_ms: 10 * 60_000,
            })
            .expect("collect garbage");
        assert_eq!(
            result,
            MiniAppPackageGcResult {
                removed_frontend_digests: vec![old_frontend.reference.digest.clone()],
                removed_instance_digests: vec![old_instance.reference.digest.clone()],
                skipped_recent: 1,
            }
        );
        assert!(store
            .verify_artifact(
                MiniAppArtifactKind::Frontend,
                &live_frontend.reference.digest
            )
            .is_ok());
        assert!(store
            .verify_artifact(
                MiniAppArtifactKind::Instance,
                &live_instance.reference.digest
            )
            .is_ok());
        assert!(store
            .verify_artifact(
                MiniAppArtifactKind::Frontend,
                &recent_frontend.reference.digest
            )
            .is_ok());
        for artifact in [&old_frontend, &old_instance] {
            assert!(!artifact.root.exists());
            assert!(!store
                .index_file(artifact.reference.kind, &artifact.reference.digest)
                .exists());
        }
    }
}
