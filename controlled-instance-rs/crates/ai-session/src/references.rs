use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

use crate::{AiSession, AiSessionReference, ProviderError};

#[derive(Debug, Clone)]
pub(crate) struct ResolvedWorkspaceReference {
    pub reference: AiSessionReference,
    pub absolute_path: PathBuf,
}

#[derive(Debug, Clone)]
pub(crate) struct ResolvedReferences {
    pub all: Vec<AiSessionReference>,
    pub workspace: Vec<ResolvedWorkspaceReference>,
}

pub(crate) fn resolve_references(
    session: &AiSession,
    references: &[AiSessionReference],
    allow_structured: bool,
) -> Result<ResolvedReferences, ProviderError> {
    let mut seen = HashSet::new();
    let mut all = Vec::new();
    let mut workspace = Vec::new();
    for reference in references {
        let reference = normalize_reference(reference)?;
        let is_workspace = matches!(reference.kind.as_str(), "file" | "directory");
        if !is_workspace && !allow_structured {
            return Err(ProviderError::new(
                "AI_SESSION_REFERENCES_UNSUPPORTED",
                format!(
                    "{} sessions do not support structured skill, app, or plugin references.",
                    session.agent
                ),
                400,
            ));
        }
        let key = format!("{}\0{}", reference.kind, reference.path);
        if !seen.insert(key) {
            continue;
        }
        if is_workspace {
            workspace.push(ResolvedWorkspaceReference {
                absolute_path: resolve_workspace_path(session, &reference)?,
                reference: reference.clone(),
            });
        }
        all.push(reference);
    }
    Ok(ResolvedReferences { all, workspace })
}

pub(crate) fn append_reference_paths(
    message: &str,
    references: &[ResolvedWorkspaceReference],
) -> String {
    if references.is_empty() {
        return message.to_string();
    }
    let lines = references
        .iter()
        .map(|reference| {
            format!(
                "{}路径：{}",
                if reference.reference.kind == "file" {
                    "文件"
                } else {
                    "目录"
                },
                reference.reference.path
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let message = message.trim();
    if message.is_empty() {
        lines
    } else {
        format!("{message}\n\n{lines}")
    }
}

fn normalize_reference(
    reference: &AiSessionReference,
) -> Result<AiSessionReference, ProviderError> {
    let reference = AiSessionReference {
        kind: reference.kind.trim().to_string(),
        name: reference.name.trim().to_string(),
        path: reference.path.trim().to_string(),
    };
    if reference.name.is_empty() || reference.path.is_empty() {
        return Err(reference_invalid(
            "Reference name and path must not be empty.",
        ));
    }
    let valid = match reference.kind.as_str() {
        "skill" => controlled_instance_protocol::is_absolute_skill_path(&reference.path),
        "app" => prefixed_reference_id(&reference.path, "app://"),
        "plugin" => prefixed_reference_id(&reference.path, "plugin://"),
        "file" | "directory" => is_workspace_reference_path(&reference.path),
        "instance" => {
            controlled_instance_protocol::parse_ai_session_instance_mention_path(&reference.path)
                .is_some()
        }
        "terminal" | "ai-session" | "browser-tab" => {
            controlled_instance_protocol::parse_ai_session_resource_mention_path(
                &reference.kind,
                &reference.path,
            )
            .is_some()
        }
        _ => false,
    };
    if !valid {
        return Err(reference_invalid(format!(
            "{} reference has an invalid target path: {}",
            reference.kind, reference.path
        )));
    }
    Ok(reference)
}

pub fn is_workspace_reference_path(value: &str) -> bool {
    if value.is_empty()
        || value.starts_with('/')
        || value.contains('\\')
        || value.contains('\0')
        || (value.len() >= 2
            && value.as_bytes()[0].is_ascii_alphabetic()
            && value.as_bytes()[1] == b':')
    {
        return false;
    }
    value
        .split('/')
        .all(|segment| !segment.is_empty() && segment != "." && segment != "..")
}

fn prefixed_reference_id(value: &str, prefix: &str) -> bool {
    value.strip_prefix(prefix).is_some_and(|id| {
        !id.is_empty()
            && !id
                .chars()
                .any(|ch| ch.is_whitespace() || matches!(ch, '/' | '\\'))
    })
}

fn resolve_workspace_path(
    session: &AiSession,
    reference: &AiSessionReference,
) -> Result<PathBuf, ProviderError> {
    let cwd = session.cwd.as_deref().ok_or_else(|| {
        ProviderError::new(
            "AI_SESSION_CWD_NOT_FOUND",
            "AI session has no accessible working directory.",
            409,
        )
    })?;
    if !Path::new(cwd).is_absolute() {
        return Err(ProviderError::new(
            "AI_SESSION_CWD_NOT_FOUND",
            "AI session has no accessible working directory.",
            409,
        ));
    }
    let root = fs::canonicalize(cwd).map_err(|_| {
        ProviderError::new(
            "AI_SESSION_CWD_NOT_FOUND",
            format!("AI session working directory does not exist: {cwd}"),
            409,
        )
    })?;
    if !fs::metadata(&root).is_ok_and(|metadata| metadata.is_dir()) {
        return Err(ProviderError::new(
            "AI_SESSION_CWD_INVALID",
            "AI session working directory is not a directory.",
            409,
        ));
    }
    let canonical = fs::canonicalize(root.join(&reference.path)).map_err(|_| {
        ProviderError::new(
            "AI_SESSION_REFERENCE_UNAVAILABLE",
            format!("Workspace reference does not exist: {}", reference.path),
            409,
        )
    })?;
    if !canonical.starts_with(&root) {
        return Err(ProviderError::new(
            "AI_SESSION_REFERENCE_PATH_INVALID",
            format!(
                "Workspace reference resolves outside the AI session cwd: {}",
                reference.path
            ),
            400,
        ));
    }
    let metadata = fs::metadata(&canonical).map_err(|_| {
        ProviderError::new(
            "AI_SESSION_REFERENCE_UNAVAILABLE",
            format!("Workspace reference is unavailable: {}", reference.path),
            409,
        )
    })?;
    let matches_kind = match reference.kind.as_str() {
        "file" => metadata.is_file(),
        "directory" => metadata.is_dir(),
        _ => false,
    };
    if !matches_kind {
        return Err(ProviderError::new(
            "AI_SESSION_REFERENCE_UNAVAILABLE",
            format!(
                "{} reference points to the wrong workspace entry type: {}",
                reference.kind, reference.name
            ),
            409,
        ));
    }
    Ok(canonical)
}

fn reference_invalid(message: impl Into<String>) -> ProviderError {
    ProviderError::new("AI_SESSION_REFERENCE_INVALID", message, 400)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::AiSession;
    use tempfile::TempDir;

    fn session(cwd: &Path) -> AiSession {
        serde_json::from_value(serde_json::json!({
            "id": "session_references",
            "agent": "claude",
            "cwd": cwd.display().to_string(),
            "status": "idle",
            "phase": "unknown"
        }))
        .expect("session")
    }

    fn reference(kind: &str, path: &str) -> AiSessionReference {
        AiSessionReference {
            kind: kind.to_string(),
            name: path.rsplit('/').next().unwrap_or(path).to_string(),
            path: path.to_string(),
        }
    }

    #[test]
    fn workspace_references_resolve_inside_cwd_and_project_paths() {
        let root = TempDir::new().expect("workspace");
        fs::create_dir_all(root.path().join("src/nested")).expect("directory");
        fs::write(root.path().join("src/main.ts"), "export {};\n").expect("file");
        let session = session(root.path());
        let resolved = resolve_references(
            &session,
            &[
                reference("file", "src/main.ts"),
                reference("directory", "src/nested"),
                reference("file", "src/main.ts"),
            ],
            false,
        )
        .expect("references");
        assert_eq!(resolved.all.len(), 2);
        assert_eq!(resolved.workspace.len(), 2);
        assert_eq!(
            append_reference_paths("Review these", &resolved.workspace),
            "Review these\n\n文件路径：src/main.ts\n目录路径：src/nested"
        );
    }

    #[test]
    fn workspace_references_reject_escape_missing_and_wrong_type() {
        let root = TempDir::new().expect("workspace");
        fs::create_dir_all(root.path().join("src")).expect("directory");
        fs::write(root.path().join("src/main.ts"), "export {};\n").expect("file");
        let session = session(root.path());
        for (kind, path, code) in [
            ("file", "../outside.ts", "AI_SESSION_REFERENCE_INVALID"),
            ("file", "src/missing.ts", "AI_SESSION_REFERENCE_UNAVAILABLE"),
            (
                "directory",
                "src/main.ts",
                "AI_SESSION_REFERENCE_UNAVAILABLE",
            ),
            ("file", "src", "AI_SESSION_REFERENCE_UNAVAILABLE"),
        ] {
            let error = resolve_references(&session, &[reference(kind, path)], false)
                .expect_err("invalid reference");
            assert_eq!(error.code, code, "{kind}:{path}");
        }
    }

    #[test]
    fn structured_references_are_only_allowed_for_structured_providers() {
        let root = TempDir::new().expect("workspace");
        let session = session(root.path());
        let skill = AiSessionReference {
            kind: "skill".to_string(),
            name: "Docs".to_string(),
            path: "/workspace/docs/SKILL.md".to_string(),
        };
        let error = resolve_references(&session, &[skill.clone()], false).expect_err("unsupported");
        assert_eq!(error.code, "AI_SESSION_REFERENCES_UNSUPPORTED");
        assert_eq!(
            resolve_references(&session, &[skill], true)
                .expect("codex reference")
                .all
                .len(),
            1
        );
    }
}
