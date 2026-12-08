use super::matcher::normalize_lexical;
use controlled_instance_protocol::{ScriptTriggerSource, TriggerSourceV2};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct ScriptSourceError {
    pub code: &'static str,
    pub status_code: u16,
    pub message: String,
}

impl ScriptSourceError {
    fn outside_workspace() -> Self {
        Self {
            code: "TRIGGER_SCRIPT_OUTSIDE_WORKSPACE",
            status_code: 403,
            message: "Script path must stay inside the instance workspace.".to_string(),
        }
    }
}

pub fn workspace_root_from_env() -> PathBuf {
    std::env::var("TASK_HANDOFF_WORKSPACE")
        .or_else(|_| std::env::var("WORKSPACE"))
        .ok()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/workspace"))
}

pub fn normalize_script_source(
    source: &TriggerSourceV2,
    workspace_root: &Path,
) -> Result<TriggerSourceV2, ScriptSourceError> {
    let TriggerSourceV2::Script(script) = source else {
        return Ok(source.clone());
    };
    let resolved = resolve_script_path(workspace_root, &script.path)?;
    let root = workspace_root
        .canonicalize()
        .unwrap_or_else(|_| normalize_lexical(workspace_root));
    let relative = resolved
        .strip_prefix(&root)
        .map_err(|_| ScriptSourceError::outside_workspace())?;
    let path = relative
        .components()
        .map(|component| component.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/");
    Ok(TriggerSourceV2::Script(ScriptTriggerSource {
        path: if path.is_empty() {
            ".".to_string()
        } else {
            path
        },
        ..script.clone()
    }))
}

pub fn normalize_stored_source(source: &TriggerSourceV2, workspace_root: &Path) -> TriggerSourceV2 {
    normalize_script_source(source, workspace_root).unwrap_or_else(|_| source.clone())
}

pub fn resolve_script_path(workspace_root: &Path, raw: &str) -> Result<PathBuf, ScriptSourceError> {
    let root = normalize_lexical(
        &workspace_root
            .canonicalize()
            .unwrap_or_else(|_| workspace_root.to_path_buf()),
    );
    let candidate = if Path::new(raw).is_absolute() {
        normalize_lexical(Path::new(raw))
    } else {
        normalize_lexical(&root.join(raw))
    };
    if !candidate.starts_with(&root) {
        return Err(ScriptSourceError::outside_workspace());
    }
    let resolved = candidate.canonicalize().unwrap_or(candidate);
    let real_root = workspace_root
        .canonicalize()
        .unwrap_or_else(|_| root.clone());
    if !resolved.starts_with(&real_root) {
        return Err(ScriptSourceError::outside_workspace());
    }
    Ok(resolved)
}
