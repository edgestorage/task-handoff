use crate::{AiSession, ProviderError};
use controlled_instance_protocol::{
    AiSessionMentionCandidate, AiSessionMentionCatalog, AiSessionMentionDiagnostic,
    AiSessionMentionDiagnosticCategory, AiSessionMentionKind,
    AI_SESSION_MENTION_DESCRIPTION_MAX_LENGTH,
};
use serde_json::Value;
use std::{
    collections::{HashSet, VecDeque},
    env, fs,
    path::{Path, PathBuf},
};

const MAX_SKILLS: usize = 1000;
const MAX_SKILL_BYTES: u64 = 1024 * 1024;
const MAX_SCAN_DEPTH: usize = 12;

pub(crate) fn claude_skill_roots(cwd: &Path) -> Vec<PathBuf> {
    let mut roots = vec![
        cwd.join(".claude/skills"),
        cwd.join(".agents/skills"),
        cwd.join(".cursor/skills"),
    ];
    let home = env::var_os("HOME").map(PathBuf::from);
    let configured_claude_dir = env::var_os("CLAUDE_CONFIG_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    if let Some(directory) =
        configured_claude_dir.or_else(|| home.as_ref().map(|home| home.join(".claude")))
    {
        roots.push(directory.join("skills"));
    }
    if let Some(home) = home {
        roots.push(home.join(".agents/skills"));
        roots.push(home.join(".cursor/skills"));
    }
    let mut seen = HashSet::new();
    roots.retain(|root| seen.insert(root.clone()));
    roots
}

pub(crate) fn claude_skill_catalog(
    session: &AiSession,
) -> Result<AiSessionMentionCatalog, ProviderError> {
    let cwd = workspace_cwd(session)?;
    let (candidates, diagnostics) = filesystem_skill_candidates(&claude_skill_roots(&cwd));
    Ok(AiSessionMentionCatalog {
        session_id: session.id.clone(),
        provider_session_id: session
            .provider_session_id
            .clone()
            .unwrap_or_else(|| session.id.clone()),
        cwd: cwd.display().to_string(),
        candidates,
        diagnostics,
    })
}

pub(crate) fn filesystem_skill_candidates(
    roots: &[PathBuf],
) -> (
    Vec<AiSessionMentionCandidate>,
    Vec<AiSessionMentionDiagnostic>,
) {
    let mut candidates = Vec::new();
    let mut diagnostics = Vec::new();
    let mut names = HashSet::new();
    for root in roots {
        if candidates.len() >= MAX_SKILLS || diagnostics.len() >= 20 {
            break;
        }
        let scan = scan_skill_files(root);
        if let Some(diagnostic) = scan.diagnostic {
            diagnostics.push(diagnostic);
        }
        for file in scan.files {
            if candidates.len() >= MAX_SKILLS {
                break;
            }
            let Some(candidate) = skill_candidate_from_file(&file) else {
                continue;
            };
            if names.insert(candidate.name.clone()) {
                candidates.push(candidate);
            }
        }
    }
    candidates.sort_by(|left, right| left.name.cmp(&right.name));
    (candidates, diagnostics)
}

pub(crate) fn normalize_opencode_skill_candidates(
    values: &[Value],
) -> Vec<AiSessionMentionCandidate> {
    let mut names = HashSet::new();
    let mut candidates = values
        .iter()
        .filter_map(|value| {
            let object = value.as_object()?;
            let name = object.get("name")?.as_str()?.trim();
            let location = object.get("location")?.as_str()?.trim();
            if !skill_invocation_name(name)
                || !Path::new(location).is_absolute()
                || !names.insert(name.to_string())
            {
                return None;
            }
            let description = object
                .get("description")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|description| !description.is_empty())
                .map(truncate_description);
            Some(AiSessionMentionCandidate {
                kind: AiSessionMentionKind::Skill,
                name: name.to_string(),
                description,
                path: location.to_string(),
                icon: None,
            })
        })
        .collect::<Vec<_>>();
    candidates.sort_by(|left, right| left.name.cmp(&right.name));
    candidates
}

pub(crate) fn skill_invocation_names(
    catalog: &AiSessionMentionCatalog,
    references: &[crate::AiSessionReference],
) -> Vec<String> {
    let available = catalog
        .candidates
        .iter()
        .filter(|candidate| candidate.kind == AiSessionMentionKind::Skill)
        .map(|candidate| (candidate.path.as_str(), candidate.name.clone()))
        .collect::<std::collections::HashMap<_, _>>();
    references
        .iter()
        .filter(|reference| reference.kind == "skill")
        .filter_map(|reference| available.get(reference.path.as_str()).cloned())
        .filter(|name| skill_invocation_name(name))
        .collect()
}

pub(crate) fn append_skill_invocations(message: &str, names: &[String]) -> String {
    if names.is_empty() {
        return message.to_string();
    }
    let commands = names
        .iter()
        .map(|name| format!("/{name}"))
        .collect::<Vec<_>>()
        .join("\n");
    let message = message.trim();
    if message.is_empty() {
        commands
    } else {
        format!("{commands}\n\n{message}")
    }
}

pub(crate) fn skill_invocation_name(name: &str) -> bool {
    let mut characters = name.chars();
    characters
        .next()
        .is_some_and(|first| first.is_ascii_alphanumeric())
        && characters.all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | ':' | '-')
        })
}

#[derive(Default)]
struct SkillFrontmatter {
    name: Option<String>,
    description: Option<String>,
}

struct SkillScan {
    files: Vec<PathBuf>,
    diagnostic: Option<AiSessionMentionDiagnostic>,
}

fn scan_skill_files(root: &Path) -> SkillScan {
    let metadata = match fs::metadata(root) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return SkillScan {
                files: Vec::new(),
                diagnostic: None,
            }
        }
        Err(error) => {
            return SkillScan {
                files: Vec::new(),
                diagnostic: Some(scan_diagnostic(root, &error)),
            }
        }
    };
    if !metadata.is_dir() {
        return SkillScan {
            files: Vec::new(),
            diagnostic: None,
        };
    }
    let mut files = Vec::new();
    let mut pending = VecDeque::from([(root.to_path_buf(), 0usize)]);
    while let Some((directory, depth)) = pending.pop_front() {
        let children = match fs::read_dir(&directory) {
            Ok(children) => children,
            Err(error) => {
                return SkillScan {
                    files,
                    diagnostic: Some(scan_diagnostic(&directory, &error)),
                }
            }
        };
        let mut children = children.filter_map(Result::ok).collect::<Vec<_>>();
        children.sort_by_key(|entry| entry.file_name());
        for child in children {
            let Ok(file_type) = child.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            let path = child.path();
            if file_type.is_dir() {
                if depth < MAX_SCAN_DEPTH {
                    pending.push_back((path, depth + 1));
                }
            } else if file_type.is_file() && child.file_name() == "SKILL.md" {
                files.push(path);
                if files.len() >= MAX_SKILLS {
                    return SkillScan {
                        files,
                        diagnostic: None,
                    };
                }
            }
        }
    }
    SkillScan {
        files,
        diagnostic: None,
    }
}

fn skill_candidate_from_file(file: &Path) -> Option<AiSessionMentionCandidate> {
    let metadata = fs::metadata(file).ok()?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_SKILL_BYTES {
        return None;
    }
    let path = fs::canonicalize(file).ok()?;
    let markdown = fs::read_to_string(&path).ok()?;
    let frontmatter = parse_skill_frontmatter(&markdown)?;
    Some(AiSessionMentionCandidate {
        kind: AiSessionMentionKind::Skill,
        name: frontmatter.name?,
        description: frontmatter
            .description
            .filter(|description| !description.is_empty())
            .map(|description| truncate_description(&description)),
        path: path.display().to_string(),
        icon: None,
    })
}

fn parse_skill_frontmatter(markdown: &str) -> Option<SkillFrontmatter> {
    let markdown = markdown.strip_prefix('\u{feff}').unwrap_or(markdown);
    let mut lines = markdown.lines();
    if lines.next()?.trim_end() != "---" {
        return None;
    }
    let mut frontmatter_lines = Vec::new();
    let mut closed = false;
    for line in lines {
        if line.trim_end() == "---" {
            closed = true;
            break;
        }
        frontmatter_lines.push(line);
    }
    if !closed {
        return None;
    }
    let mut result = SkillFrontmatter::default();
    let mut index = 0usize;
    while index < frontmatter_lines.len() {
        let line = frontmatter_lines[index];
        let Some((key, raw_value)) = line.split_once(':') else {
            index += 1;
            continue;
        };
        let key = key.trim();
        if key != "name" && key != "description" {
            index += 1;
            continue;
        }
        let raw_value = raw_value.trim();
        let value = if matches!(raw_value, "|" | "|-" | "|+" | ">" | ">-" | ">+") {
            let folded = raw_value.starts_with('>');
            let mut collected = Vec::new();
            while index + 1 < frontmatter_lines.len() {
                let next = frontmatter_lines[index + 1];
                if !next.trim().is_empty() && !next.starts_with(' ') && !next.starts_with('\t') {
                    break;
                }
                index += 1;
                collected.push(next.trim_start());
            }
            if folded {
                collected
                    .join(" ")
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
            } else {
                collected.join("\n")
            }
        } else {
            parse_yaml_scalar(raw_value)
        };
        let value = value.trim().to_string();
        if key == "name" {
            if !skill_invocation_name(&value) {
                return None;
            }
            result.name = Some(value);
        } else {
            result.description = Some(value);
        }
        index += 1;
    }
    if result.name.is_none() {
        return None;
    }
    Some(result)
}

fn parse_yaml_scalar(value: &str) -> String {
    if value.starts_with('"') && value.ends_with('"') {
        if let Ok(parsed) = serde_json::from_str::<String>(value) {
            return parsed;
        }
    }
    if value.starts_with('\'') && value.ends_with('\'') && value.len() >= 2 {
        return value[1..value.len() - 1].replace("''", "'");
    }
    value.to_string()
}

fn truncate_description(description: &str) -> String {
    let mut utf16_length = 0usize;
    let cutoff = description.char_indices().find_map(|(offset, character)| {
        utf16_length += character.len_utf16();
        (utf16_length > AI_SESSION_MENTION_DESCRIPTION_MAX_LENGTH).then_some(offset)
    });
    cutoff
        .map(|cutoff| description[..cutoff].trim_end().to_string())
        .unwrap_or_else(|| description.to_string())
}

fn scan_diagnostic(root: &Path, error: &std::io::Error) -> AiSessionMentionDiagnostic {
    AiSessionMentionDiagnostic {
        category: AiSessionMentionDiagnosticCategory::Skills,
        code: "SKILL_SCAN_FAILED".to_string(),
        message: format!("{}: {error}", root.display())
            .chars()
            .take(2000)
            .collect(),
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_plain_quoted_and_block_skill_frontmatter() {
        let plain =
            parse_skill_frontmatter("---\nname: docs\ndescription: Read docs\n---\n# Docs\n")
                .expect("plain");
        assert_eq!(plain.name.as_deref(), Some("docs"));
        assert_eq!(plain.description.as_deref(), Some("Read docs"));

        let quoted = parse_skill_frontmatter(
            "---\nname: \"release-notes\"\ndescription: 'Keep it short'\n---\n",
        )
        .expect("quoted");
        assert_eq!(quoted.name.as_deref(), Some("release-notes"));
        assert_eq!(quoted.description.as_deref(), Some("Keep it short"));

        let block = parse_skill_frontmatter(
            "---\nname: audit\ndescription: >\n  Inspect the\n  whole workspace.\n---\n",
        )
        .expect("block");
        assert_eq!(
            block.description.as_deref(),
            Some("Inspect the whole workspace.")
        );
    }

    #[test]
    fn malformed_or_unsafe_skill_names_are_ignored() {
        for markdown in [
            "name: no-frontmatter\n",
            "---\ndescription: missing name\n---\n",
            "---\nname: bad name\ndescription: unsafe\n---\n",
            "---\nname: /slash\ndescription: unsafe\n---\n",
        ] {
            assert!(parse_skill_frontmatter(markdown).is_none());
        }
    }

    #[test]
    fn filesystem_catalog_isolates_malformed_entries_and_deduplicates_names() {
        let root = tempfile::TempDir::new().expect("root");
        let first = root.path().join("one");
        let second = root.path().join("two");
        let invalid = root.path().join("invalid");
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&second).unwrap();
        fs::create_dir_all(&invalid).unwrap();
        fs::write(
            first.join("SKILL.md"),
            "---\nname: docs\ndescription: First\n---\n",
        )
        .unwrap();
        fs::write(
            second.join("SKILL.md"),
            "---\nname: docs\ndescription: Second\n---\n",
        )
        .unwrap();
        fs::write(invalid.join("SKILL.md"), "---\nname: bad name\n---\n").unwrap();
        let (candidates, diagnostics) = filesystem_skill_candidates(&[root.path().to_path_buf()]);
        assert!(diagnostics.is_empty());
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].name, "docs");
        assert_eq!(candidates[0].description.as_deref(), Some("First"));
    }

    #[test]
    fn filesystem_catalog_prefers_earlier_project_roots() {
        let project = tempfile::TempDir::new().expect("project");
        let user = tempfile::TempDir::new().expect("user");
        let project_skill = project.path().join("project");
        let user_skill = user.path().join("user");
        fs::create_dir_all(&project_skill).unwrap();
        fs::create_dir_all(&user_skill).unwrap();
        fs::write(
            project_skill.join("SKILL.md"),
            "---\nname: shared\ndescription: Project wins\n---\n",
        )
        .unwrap();
        fs::write(
            user_skill.join("SKILL.md"),
            "---\nname: shared\ndescription: User loses\n---\n",
        )
        .unwrap();
        let (candidates, diagnostics) =
            filesystem_skill_candidates(&[project.path().to_path_buf(), user.path().to_path_buf()]);
        assert!(diagnostics.is_empty());
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].description.as_deref(), Some("Project wins"));
        assert_eq!(
            candidates[0].path,
            fs::canonicalize(project_skill.join("SKILL.md"))
                .unwrap()
                .display()
                .to_string()
        );
    }

    #[test]
    fn opencode_skills_normalize_each_entry_without_rejecting_the_catalog() {
        let candidates = normalize_opencode_skill_candidates(&[
            serde_json::json!({ "name": "docs", "description": "Read docs", "location": "/workspace/docs/SKILL.md" }),
            serde_json::json!({ "name": "bad name", "location": "/workspace/bad/SKILL.md" }),
            serde_json::json!({ "name": "relative", "location": "relative/SKILL.md" }),
            serde_json::json!({ "description": "missing name", "location": "/workspace/missing/SKILL.md" }),
        ]);
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].name, "docs");
    }
}
