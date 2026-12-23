use crate::{AiSession, ProviderError};
use controlled_instance_protocol::{
    AiSessionCreationMentionFileSearch, AiSessionMentionCandidate, AiSessionMentionCatalog,
    AiSessionMentionFileSearch, AiSessionMentionKind,
};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    ffi::OsStr,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use uuid::Uuid;

const DEFAULT_MAX_INDEX_ENTRIES: usize = 20_000;
const DEFAULT_MAX_CANDIDATES: usize = 200;
const DEFAULT_CACHE_TTL: Duration = Duration::from_secs(2);
const MAX_CACHED_WORKSPACES: usize = 32;
const IGNORED_DIRECTORIES: [&str; 7] = [
    ".git",
    ".next",
    ".cache",
    "node_modules",
    "dist",
    "build",
    "target",
];

#[derive(Debug, Clone)]
struct WorkspaceEntry {
    kind: AiSessionMentionKind,
    name: String,
    path: String,
}

#[derive(Debug, Clone)]
struct WorkspaceIndex {
    entries: Vec<WorkspaceEntry>,
    complete: bool,
}

struct CachedWorkspaceIndex {
    expires_at: Instant,
    index: Arc<WorkspaceIndex>,
}

/// Provider-independent file and directory mention source for an AI Session cwd.
///
/// Git workspaces use the tracked/untracked index so ignored files are not
/// suggested. Non-git workspaces use a bounded filesystem walk. Symlinks are
/// intentionally omitted because mention paths must stay inside the workspace.
pub struct WorkspaceMentionSource {
    cache: Mutex<HashMap<PathBuf, CachedWorkspaceIndex>>,
}

impl Default for WorkspaceMentionSource {
    fn default() -> Self {
        Self::new()
    }
}

impl WorkspaceMentionSource {
    pub fn new() -> Self {
        Self {
            cache: Mutex::new(HashMap::new()),
        }
    }

    pub fn catalog(&self, session: &AiSession) -> Result<AiSessionMentionCatalog, ProviderError> {
        let cwd = workspace_cwd(session)?;
        Ok(AiSessionMentionCatalog {
            session_id: session.id.clone(),
            provider_session_id: session
                .provider_session_id
                .clone()
                .unwrap_or_else(|| session.id.clone()),
            cwd: cwd.display().to_string(),
            candidates: Vec::new(),
            diagnostics: Vec::new(),
        })
    }

    pub fn search_files(
        &self,
        session: &AiSession,
        query: &str,
    ) -> Result<AiSessionMentionFileSearch, ProviderError> {
        let cwd = workspace_cwd(session)?;
        let search = self.search_workspace(&cwd, query);
        Ok(AiSessionMentionFileSearch {
            session_id: session.id.clone(),
            cwd: search.cwd,
            query: search.query,
            request_id: search.request_id,
            candidates: search.candidates,
            complete: search.complete,
        })
    }

    pub fn search_workspace_files(
        &self,
        cwd: &Path,
        query: &str,
    ) -> Result<AiSessionCreationMentionFileSearch, ProviderError> {
        let cwd = workspace_directory(cwd)?;
        Ok(self.search_workspace(&cwd, query))
    }

    pub fn invalidate(&self, cwd: Option<&Path>) {
        let mut cache = self
            .cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(cwd) = cwd {
            cache.remove(cwd);
        } else {
            cache.clear();
        }
    }

    fn index(&self, cwd: &Path) -> Arc<WorkspaceIndex> {
        {
            let mut cache = self
                .cache
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(cached) = cache.get(cwd) {
                if cached.expires_at > Instant::now() {
                    return Arc::clone(&cached.index);
                }
                cache.remove(cwd);
            }
        }

        let index = Arc::new(
            git_workspace_index(cwd)
                .unwrap_or_else(|| walk_workspace_index(cwd, DEFAULT_MAX_INDEX_ENTRIES)),
        );
        let mut cache = self
            .cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if cache.len() >= MAX_CACHED_WORKSPACES {
            cache.clear();
        }
        cache.insert(
            cwd.to_path_buf(),
            CachedWorkspaceIndex {
                expires_at: Instant::now() + DEFAULT_CACHE_TTL,
                index: Arc::clone(&index),
            },
        );
        index
    }

    fn search_workspace(&self, cwd: &Path, query: &str) -> AiSessionCreationMentionFileSearch {
        let index = self.index(cwd);
        let normalized_query = query.trim().to_lowercase();
        let mut matches = index
            .entries
            .iter()
            .filter_map(|entry| mention_score(entry, &normalized_query).map(|score| (entry, score)))
            .collect::<Vec<_>>();
        matches.sort_by(|(left_entry, left_score), (right_entry, right_score)| {
            left_score
                .total_cmp(right_score)
                .then_with(|| left_entry.path.cmp(&right_entry.path))
        });
        let complete = index.complete && matches.len() <= DEFAULT_MAX_CANDIDATES;
        AiSessionCreationMentionFileSearch {
            cwd: cwd.display().to_string(),
            query: query.trim().to_string(),
            request_id: format!("mention_{}", &Uuid::new_v4().simple().to_string()[..20]),
            candidates: matches
                .iter()
                .take(DEFAULT_MAX_CANDIDATES)
                .map(|(entry, _)| AiSessionMentionCandidate {
                    kind: entry.kind,
                    name: entry.name.clone(),
                    description: None,
                    path: entry.path.clone(),
                    icon: None,
                })
                .collect(),
            complete,
        }
    }
}

pub fn workspace_mention_source() -> &'static WorkspaceMentionSource {
    static SOURCE: OnceLock<WorkspaceMentionSource> = OnceLock::new();
    SOURCE.get_or_init(WorkspaceMentionSource::new)
}

fn workspace_cwd(session: &AiSession) -> Result<PathBuf, ProviderError> {
    let cwd = session
        .cwd
        .as_deref()
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_CWD_NOT_FOUND",
                "AI session has no accessible working directory.",
                409,
            )
        })?;
    workspace_directory(&cwd)
}

fn workspace_directory(cwd: &Path) -> Result<PathBuf, ProviderError> {
    if !cwd.is_absolute() {
        return Err(ProviderError::new(
            "AI_SESSION_CWD_NOT_FOUND",
            "AI session has no accessible working directory.",
            409,
        ));
    }
    let cwd = fs::canonicalize(cwd).map_err(|_| {
        ProviderError::new(
            "AI_SESSION_CWD_NOT_FOUND",
            "AI session working directory does not exist.",
            409,
        )
    })?;
    if !cwd.is_dir() {
        return Err(ProviderError::new(
            "AI_SESSION_CWD_INVALID",
            "AI session working directory is not a directory.",
            409,
        ));
    }
    Ok(cwd)
}

fn git_workspace_index(cwd: &Path) -> Option<WorkspaceIndex> {
    let output = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args([
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let paths = output
        .stdout
        .split(|byte| *byte == 0)
        .filter_map(|value| normalize_relative_path(&String::from_utf8_lossy(value)))
        .filter(|relative| workspace_entry_exists(cwd, relative))
        .collect::<Vec<_>>();
    Some(workspace_index_from_paths(
        &paths,
        DEFAULT_MAX_INDEX_ENTRIES,
    ))
}

fn workspace_entry_exists(cwd: &Path, relative: &str) -> bool {
    fs::symlink_metadata(cwd.join(relative))
        .map(|metadata| {
            !metadata.file_type().is_symlink() && (metadata.is_file() || metadata.is_dir())
        })
        .unwrap_or(false)
}

fn workspace_index_from_paths(paths: &[String], max_entries: usize) -> WorkspaceIndex {
    let mut entries = Vec::new();
    let mut seen = HashSet::new();
    let mut complete = true;
    'paths: for relative_path in paths {
        let segments = relative_path.split('/').collect::<Vec<_>>();
        for index in 1..segments.len() {
            let directory_path = segments[..index].join("/");
            add_entry(
                &mut entries,
                &mut seen,
                WorkspaceEntry {
                    kind: AiSessionMentionKind::Directory,
                    name: segments[index - 1].to_string(),
                    path: directory_path,
                },
            );
            if entries.len() >= max_entries {
                complete = false;
                break 'paths;
            }
        }
        add_entry(
            &mut entries,
            &mut seen,
            WorkspaceEntry {
                kind: AiSessionMentionKind::File,
                name: segments.last().copied().unwrap_or_default().to_string(),
                path: relative_path.clone(),
            },
        );
        if entries.len() >= max_entries {
            complete = false;
            break;
        }
    }
    WorkspaceIndex { entries, complete }
}

fn walk_workspace_index(cwd: &Path, max_entries: usize) -> WorkspaceIndex {
    let mut entries = Vec::new();
    let mut seen = HashSet::new();
    let mut pending = VecDeque::from([(cwd.to_path_buf(), String::new())]);
    let mut complete = true;
    while let Some((absolute_path, relative_path)) = pending.pop_front() {
        let children = match fs::read_dir(&absolute_path) {
            Ok(children) => children,
            Err(_) => {
                complete = false;
                continue;
            }
        };
        let mut children = children.filter_map(Result::ok).collect::<Vec<_>>();
        children.sort_by_key(|entry| entry.file_name());
        for child in children {
            let file_type = match child.file_type() {
                Ok(file_type) => file_type,
                Err(_) => {
                    complete = false;
                    continue;
                }
            };
            if file_type.is_symlink() {
                continue;
            }
            let name = child.file_name().to_string_lossy().to_string();
            let child_relative = if relative_path.is_empty() {
                name.clone()
            } else {
                format!("{relative_path}/{name}")
            };
            if file_type.is_dir() {
                if IGNORED_DIRECTORIES
                    .iter()
                    .any(|ignored| child.file_name() == OsStr::new(ignored))
                {
                    continue;
                }
                add_entry(
                    &mut entries,
                    &mut seen,
                    WorkspaceEntry {
                        kind: AiSessionMentionKind::Directory,
                        name: name.clone(),
                        path: child_relative.clone(),
                    },
                );
                pending.push_back((child.path(), child_relative));
            } else if file_type.is_file() {
                add_entry(
                    &mut entries,
                    &mut seen,
                    WorkspaceEntry {
                        kind: AiSessionMentionKind::File,
                        name,
                        path: child_relative,
                    },
                );
            }
            if entries.len() >= max_entries {
                complete = false;
                return WorkspaceIndex { entries, complete };
            }
        }
    }
    WorkspaceIndex { entries, complete }
}

fn add_entry(entries: &mut Vec<WorkspaceEntry>, seen: &mut HashSet<String>, entry: WorkspaceEntry) {
    let key = format!("{}:{}", entry.kind.as_str(), entry.path);
    if seen.insert(key) {
        entries.push(entry);
    }
}

fn normalize_relative_path(value: &str) -> Option<String> {
    let normalized = value
        .trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .to_string();
    if normalized.is_empty()
        || normalized.starts_with('/')
        || normalized.split('/').any(|segment| segment == "..")
    {
        return None;
    }
    Some(normalized)
}

fn mention_score(entry: &WorkspaceEntry, query: &str) -> Option<f64> {
    if query.is_empty() {
        return Some(0.0);
    }
    let name = entry.name.to_lowercase();
    let entry_path = entry.path.to_lowercase();
    if name == query {
        return Some(0.0);
    }
    if name.starts_with(query) {
        return Some(1.0);
    }
    if name.contains(query) {
        return Some(2.0);
    }
    if entry_path.contains(query) {
        return Some(3.0);
    }
    subsequence_gaps(&entry_path, query).map(|gaps| 4.0 + gaps as f64 / 10_000.0)
}

fn subsequence_gaps(value: &str, query: &str) -> Option<usize> {
    let query = query.chars().collect::<Vec<_>>();
    let mut query_index = 0;
    let mut gaps = 0;
    for value_character in value.chars() {
        if query_index >= query.len() {
            break;
        }
        if value_character == query[query_index] {
            query_index += 1;
        } else if query_index > 0 {
            gaps += 1;
        }
    }
    (query_index == query.len()).then_some(gaps)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::AiSessionControlProvider;
    use controlled_instance_protocol::AiSessionProviderCapability;
    use serde_json::json;

    struct DefaultMentionProvider;

    #[async_trait::async_trait]
    impl AiSessionControlProvider for DefaultMentionProvider {
        fn agent(&self) -> &str {
            "claude"
        }

        fn capability(&self) -> AiSessionProviderCapability {
            AiSessionProviderCapability {
                agent: self.agent().to_string(),
                actions: Default::default(),
                permission_modes: Vec::new(),
                timeline: Default::default(),
                model_selection: None,
                reasoning_effort: None,
                hierarchy: None,
                mentions: Some(
                    controlled_instance_protocol::AiSessionMentionCapabilities::files_and_directories(),
                ),
                subscription: None,
            }
        }
    }

    fn session(agent: &str, cwd: &Path) -> AiSession {
        serde_json::from_value(json!({
            "id": format!("ais_{agent}"),
            "agent": agent,
            "providerSessionId": format!("provider_{agent}"),
            "cwd": cwd.display().to_string(),
        }))
        .expect("session")
    }

    #[test]
    fn workspace_mentions_search_files_and_directories_for_every_provider() {
        let root = tempfile::tempdir().expect("temp workspace");
        fs::create_dir_all(root.path().join("src")).expect("src");
        fs::create_dir_all(root.path().join("docs")).expect("docs");
        fs::write(root.path().join("src").join("Exact Name.ts"), "").expect("file");
        fs::write(root.path().join("docs").join("guide.md"), "").expect("guide");
        let source = WorkspaceMentionSource::new();
        let session = session("claude", root.path());

        let catalog = source.catalog(&session).expect("catalog");
        assert_eq!(
            fs::canonicalize(root.path())
                .expect("canonical root")
                .display()
                .to_string(),
            catalog.cwd
        );
        assert!(catalog.candidates.is_empty());

        let files = source.search_files(&session, "exact").expect("files");
        assert_eq!(files.candidates.len(), 1);
        assert_eq!(files.candidates[0].kind, AiSessionMentionKind::File);
        assert_eq!(files.candidates[0].path, "src/Exact Name.ts");
        assert!(files.complete);

        let directories = source.search_files(&session, "docs").expect("directories");
        assert!(directories.candidates.iter().any(|candidate| candidate.kind
            == AiSessionMentionKind::Directory
            && candidate.path == "docs"));
    }

    #[test]
    fn git_workspace_mentions_exclude_ignored_and_deleted_paths() {
        let root = tempfile::tempdir().expect("temp workspace");
        let cwd = root.path();
        assert!(Command::new("git")
            .arg("-C")
            .arg(cwd)
            .args(["init", "-q"])
            .status()
            .is_ok_and(|status| status.success()));
        fs::write(cwd.join(".gitignore"), "ignored.md\n").expect("gitignore");
        fs::write(cwd.join("kept.md"), "").expect("kept");
        fs::write(cwd.join("deleted.md"), "").expect("deleted");
        assert!(Command::new("git")
            .arg("-C")
            .arg(cwd)
            .args(["add", ".gitignore", "kept.md", "deleted.md"])
            .status()
            .is_ok_and(|status| status.success()));
        fs::remove_file(cwd.join("deleted.md")).expect("remove deleted");
        fs::write(cwd.join("ignored.md"), "").expect("ignored");
        fs::write(cwd.join("untracked.md"), "").expect("untracked");

        let source = WorkspaceMentionSource::new();
        let session = session("claude", cwd);
        assert!(source
            .search_files(&session, "deleted")
            .expect("deleted")
            .candidates
            .is_empty());
        assert!(source
            .search_files(&session, "ignored")
            .expect("ignored")
            .candidates
            .is_empty());
        assert_eq!(
            source
                .search_files(&session, "untracked")
                .expect("untracked")
                .candidates[0]
                .path,
            "untracked.md"
        );
    }

    #[tokio::test]
    async fn non_codex_providers_use_workspace_mentions_by_default() {
        let root = tempfile::tempdir().expect("temp workspace");
        fs::create_dir_all(root.path().join("src")).expect("src");
        fs::write(root.path().join("src").join("main.rs"), "").expect("file");
        let provider = DefaultMentionProvider;
        let session = session("claude", root.path());

        let catalog = provider.mention_catalog(&session).await.expect("catalog");
        assert!(catalog.candidates.is_empty());
        let search = provider
            .search_mention_files(&session, "main")
            .await
            .expect("search");
        assert_eq!(search.candidates[0].path, "src/main.rs");
    }
}
