use serde::{Deserialize, Serialize};

use crate::{RepositoryDirectoryEntry, RepositoryFileContent, RepositoryPathSearchEntry};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeFileDirectoryListing {
    pub path: String,
    pub entries: Vec<RepositoryDirectoryEntry>,
    pub snapshot_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeFileDrive {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeFileDrives {
    pub drives: Vec<RuntimeFileDrive>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeFileSearchResult {
    pub entries: Vec<RepositoryPathSearchEntry>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeFileCreateRequest {
    pub path: String,
    #[serde(default)]
    pub content: String,
    pub expected_snapshot_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeFileWriteRequest {
    pub path: String,
    pub content: String,
    pub expected_version: String,
    pub expected_snapshot_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeFileRenameRequest {
    pub path: String,
    pub destination: String,
    pub expected_version: String,
    pub expected_snapshot_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeFileDeleteRequest {
    pub path: String,
    pub expected_version: String,
    pub expected_snapshot_id: String,
    pub confirm: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeFileMutationResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<RepositoryFileContent>,
    pub snapshot_id: String,
}
