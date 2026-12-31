use std::{
    env, fs,
    path::{Component, Path, PathBuf},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileAccessScopeMode {
    Unrestricted,
    InstanceDirectory,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimePathError {
    pub code: &'static str,
    pub status_code: u16,
    pub message: String,
}

impl RuntimePathError {
    fn required() -> Self {
        Self {
            code: "RUNTIME_PATH_REQUIRED",
            status_code: 400,
            message: "A runtime path is required.".to_string(),
        }
    }
    fn too_long() -> Self {
        Self {
            code: "RUNTIME_PATH_TOO_LONG",
            status_code: 400,
            message: "The runtime path is too long.".to_string(),
        }
    }
    fn invalid() -> Self {
        Self {
            code: "RUNTIME_PATH_INVALID",
            status_code: 400,
            message: "The runtime path contains an invalid character.".to_string(),
        }
    }
    fn not_found() -> Self {
        Self {
            code: "RUNTIME_PATH_NOT_FOUND",
            status_code: 404,
            message: "Runtime path does not exist.".to_string(),
        }
    }
    fn inaccessible() -> Self {
        Self {
            code: "RUNTIME_PATH_INACCESSIBLE",
            status_code: 403,
            message: "Runtime path is not accessible.".to_string(),
        }
    }
    pub fn scope_denied() -> Self {
        Self {
            code: "RUNTIME_PATH_SCOPE_DENIED",
            status_code: 403,
            message: "Runtime path is outside the permitted instance file access scope."
                .to_string(),
        }
    }
}

pub fn instance_workspace_root() -> PathBuf {
    let workspace = env::var("TASK_HANDOFF_WORKSPACE")
        .or_else(|_| env::var("WORKSPACE"))
        .ok()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/workspace"));
    if workspace.is_absolute() {
        workspace
    } else {
        env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(workspace)
    }
}

pub fn file_access_scope_mode() -> FileAccessScopeMode {
    // The option is hidden until its settings surface and runtime behavior are
    // ready. A stale private config must not activate it in the meantime.
    if env::var("TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED")
        .ok()
        .as_deref()
        != Some("1")
    {
        return FileAccessScopeMode::Unrestricted;
    }
    // The private config file is rewritten by node-agent, so read it first to
    // make a live scope change visible without restarting the instance.
    if let Some(path) = env::var("TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH")
        .ok()
        .filter(|value| !value.trim().is_empty())
    {
        if let Ok(serialized) = fs::read_to_string(path) {
            if let Ok(root) = serde_json::from_str::<serde_json::Value>(&serialized) {
                if let Some(mode) = root
                    .get("fileAccessScope")
                    .and_then(|value| serde_json::to_string(value).ok())
                    .and_then(|value| parse_scope_mode(&value))
                {
                    return mode;
                }
            }
        }
    }
    env::var("TASK_HANDOFF_PRIVATE_FILE_ACCESS_SCOPE_JSON")
        .ok()
        .and_then(|serialized| parse_scope_mode(&serialized))
        .unwrap_or(FileAccessScopeMode::Unrestricted)
}

pub fn file_access_roots() -> Vec<PathBuf> {
    match file_access_scope_mode() {
        FileAccessScopeMode::Unrestricted => Vec::new(),
        FileAccessScopeMode::InstanceDirectory => {
            vec![real_path_or_self(instance_workspace_root())]
        }
    }
}

pub fn resolve_runtime_path(
    raw: &str,
    base: &Path,
    must_exist: bool,
    scope: FileAccessScopeMode,
) -> Result<PathBuf, RuntimePathError> {
    if raw.trim().is_empty() {
        return Err(RuntimePathError::required());
    }
    if raw.len() > 4_096 {
        return Err(RuntimePathError::too_long());
    }
    if raw.contains('\0') {
        return Err(RuntimePathError::invalid());
    }
    #[cfg(windows)]
    let normalized_raw = normalize_windows_drive_alias(raw).unwrap_or_else(|| raw.to_string());
    #[cfg(windows)]
    let raw = normalized_raw.as_str();
    let base = real_path_or_self(&normalize_lexical(base));
    let lexical = normalize_lexical(&if Path::new(raw).is_absolute() {
        PathBuf::from(raw)
    } else {
        base.join(raw)
    });
    let canonical = canonicalize_target(&lexical, must_exist)?;
    if scope == FileAccessScopeMode::InstanceDirectory {
        let root = real_path_or_self(&instance_workspace_root());
        if !canonical.starts_with(&root) {
            return Err(RuntimePathError::scope_denied());
        }
    }
    Ok(canonical)
}

#[cfg(any(windows, test))]
fn normalize_windows_drive_alias(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    if bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Some(format!("{}:/", &raw[..1]));
    }
    if bytes.len() < 3 || bytes[0] != b'/' || !bytes[1].is_ascii_alphabetic() || bytes[2] != b':' {
        return None;
    }
    if bytes.len() > 3 && !matches!(bytes[3], b'/' | b'\\') {
        return None;
    }
    let rest = &raw[3..];
    let suffix = if rest.is_empty() { "/" } else { rest };
    Some(format!("{}:{}", &raw[1..2], suffix))
}

pub fn canonicalize_target(lexical: &Path, must_exist: bool) -> Result<PathBuf, RuntimePathError> {
    match lexical.canonicalize() {
        Ok(value) => Ok(value),
        Err(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) && !must_exist =>
        {
            let mut missing = Vec::new();
            let mut current = lexical.to_path_buf();
            loop {
                let Some(parent) = current.parent() else {
                    return Ok(lexical.to_path_buf());
                };
                if let Some(name) = current.file_name() {
                    missing.push(name.to_os_string());
                }
                let parent = parent.to_path_buf();
                if parent == current {
                    return Ok(lexical.to_path_buf());
                }
                current = parent;
                if current.exists() {
                    let mut resolved = real_path_or_self(&current);
                    for name in missing.iter().rev() {
                        resolved.push(name);
                    }
                    return Ok(resolved);
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err(RuntimePathError::not_found())
        }
        Err(_) => Err(RuntimePathError::inaccessible()),
    }
}

pub fn real_path_or_self(path: impl AsRef<Path>) -> PathBuf {
    path.as_ref()
        .canonicalize()
        .unwrap_or_else(|_| path.as_ref().to_path_buf())
}

pub fn normalize_lexical(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    if normalized.as_os_str().is_empty() {
        PathBuf::from(".")
    } else {
        normalized
    }
}

fn parse_scope_mode(serialized: &str) -> Option<FileAccessScopeMode> {
    let value = serde_json::from_str::<serde_json::Value>(serialized).ok()?;
    match value.get("mode").and_then(|mode| mode.as_str()) {
        Some("instance-directory") => Some(FileAccessScopeMode::InstanceDirectory),
        Some("unrestricted") | None => Some(FileAccessScopeMode::Unrestricted),
        Some(_) => Some(FileAccessScopeMode::Unrestricted),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unrestricted_resolves_absolute_tmp_paths() {
        let base = tempfile::tempdir().expect("base");
        let outside = tempfile::tempdir().expect("outside");
        let file = outside.path().join("note.txt");
        fs::write(&file, "hello").expect("file");
        let resolved = resolve_runtime_path(
            file.to_string_lossy().as_ref(),
            base.path(),
            true,
            FileAccessScopeMode::Unrestricted,
        )
        .expect("resolve");
        assert_eq!(resolved, fs::canonicalize(file).expect("canonical"));
    }

    #[test]
    fn instance_directory_scope_rejects_outside_paths() {
        let base = tempfile::tempdir().expect("base");
        let outside = tempfile::tempdir().expect("outside");
        fs::write(outside.path().join("note.txt"), "hello").expect("file");
        let denied = resolve_runtime_path(
            outside.path().join("note.txt").to_string_lossy().as_ref(),
            base.path(),
            true,
            FileAccessScopeMode::InstanceDirectory,
        )
        .expect_err("outside should be denied");
        assert_eq!(denied.code, "RUNTIME_PATH_SCOPE_DENIED");
    }

    #[test]
    fn windows_drive_alias_normalizes_posix_style_drive_paths() {
        assert_eq!(
            normalize_windows_drive_alias("/C:/Users/me/backup"),
            Some("C:/Users/me/backup".to_string())
        );
        assert_eq!(
            normalize_windows_drive_alias("/c:\\Users\\me\\backup"),
            Some("c:\\Users\\me\\backup".to_string())
        );
        assert_eq!(
            normalize_windows_drive_alias("/C:"),
            Some("C:/".to_string())
        );
        assert_eq!(normalize_windows_drive_alias("D:"), Some("D:/".to_string()));
        assert_eq!(normalize_windows_drive_alias("/Users/me/backup"), None);
        assert_eq!(normalize_windows_drive_alias("//server/share"), None);
    }
}
