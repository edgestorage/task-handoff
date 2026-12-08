use crate::runtime_path::{
    file_access_scope_mode, instance_workspace_root, real_path_or_self, resolve_runtime_path,
    RuntimePathError,
};
use controlled_instance_protocol::{ScriptTriggerSource, TriggerSourceV2};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct ScriptSourceError {
    pub code: &'static str,
    pub status_code: u16,
    pub message: String,
}

impl From<RuntimePathError> for ScriptSourceError {
    fn from(error: RuntimePathError) -> Self {
        let code = match error.code {
            "RUNTIME_PATH_SCOPE_DENIED" => "TRIGGER_SCRIPT_OUTSIDE_SCOPE",
            "RUNTIME_PATH_NOT_FOUND" => "TRIGGER_SCRIPT_NOT_FOUND",
            _ => "TRIGGER_SCRIPT_PATH_INVALID",
        };
        Self {
            code,
            status_code: error.status_code,
            message: error.message,
        }
    }
}

pub fn workspace_root_from_env() -> PathBuf {
    instance_workspace_root()
}

pub fn normalize_script_source(
    source: &TriggerSourceV2,
    workspace_root: &Path,
) -> Result<TriggerSourceV2, ScriptSourceError> {
    let TriggerSourceV2::Script(script) = source else {
        return Ok(source.clone());
    };
    let resolved = resolve_script_path_for(workspace_root, &script.path, false)?;
    let root = real_path_or_self(workspace_root);
    let path = match resolved.strip_prefix(&root) {
        Ok(relative) => {
            let value = relative
                .components()
                .map(|component| component.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/");
            if value.is_empty() {
                ".".to_string()
            } else {
                value
            }
        }
        Err(_) => resolved.to_string_lossy().into_owned(),
    };
    Ok(TriggerSourceV2::Script(ScriptTriggerSource {
        path,
        ..script.clone()
    }))
}

pub fn normalize_stored_source(source: &TriggerSourceV2, workspace_root: &Path) -> TriggerSourceV2 {
    normalize_script_source(source, workspace_root).unwrap_or_else(|_| source.clone())
}

pub fn resolve_script_path(workspace_root: &Path, raw: &str) -> Result<PathBuf, ScriptSourceError> {
    resolve_script_path_for(workspace_root, raw, true)
}

fn resolve_script_path_for(
    workspace_root: &Path,
    raw: &str,
    must_exist: bool,
) -> Result<PathBuf, ScriptSourceError> {
    resolve_runtime_path(raw, workspace_root, must_exist, file_access_scope_mode())
        .map_err(ScriptSourceError::from)
}
