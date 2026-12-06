use std::{
    env, fs,
    path::{Path, PathBuf},
};

pub fn find_codex_transcript_path(session_id: &str) -> Option<PathBuf> {
    let codex_home = codex_home_from_env()?;
    find_codex_transcript_path_in(&codex_home, session_id)
}

fn codex_home_from_env() -> Option<PathBuf> {
    env::var_os("CODEX_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            env::var_os("HOME")
                .filter(|value| !value.is_empty())
                .map(|home| PathBuf::from(home).join(".codex"))
        })
}

pub fn find_codex_transcript_path_in(codex_home: &Path, session_id: &str) -> Option<PathBuf> {
    let session_id = session_id.trim();
    if session_id.is_empty() {
        return None;
    }
    let mut pending = vec![codex_home.join("sessions")];
    while let Some(directory) = pending.pop() {
        let Ok(entries) = fs::read_dir(directory) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if file_type.is_dir() {
                pending.push(path);
            } else if file_type.is_file()
                && path.extension().and_then(|value| value.to_str()) == Some("jsonl")
                && path
                    .file_name()
                    .and_then(|value| value.to_str())
                    .is_some_and(|name| name.contains(session_id))
            {
                return Some(path);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_nested_rollout_by_provider_session_id() {
        let root = tempfile::tempdir().expect("tempdir");
        let sessions = root
            .path()
            .join("sessions")
            .join("2026")
            .join("12")
            .join("07");
        fs::create_dir_all(&sessions).expect("sessions");
        let transcript = sessions.join("rollout-2026-12-07T01-14-26-session-1.jsonl");
        fs::write(&transcript, "{}").expect("transcript");
        fs::write(sessions.join("rollout-other.jsonl"), "{}").expect("other");

        assert_eq!(
            find_codex_transcript_path_in(root.path(), "session-1"),
            Some(transcript)
        );
        assert_eq!(find_codex_transcript_path_in(root.path(), "missing"), None);
        assert_eq!(find_codex_transcript_path_in(root.path(), "  "), None);
    }
}
