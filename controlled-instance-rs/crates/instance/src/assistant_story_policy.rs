use controlled_instance_ai_session::{AiSessionCreateInput, ProviderError};
use serde::Deserialize;
use std::path::{Component, Path, PathBuf};

pub(crate) const ASSISTANT_STORY_PROTOCOL_VERSION: &str = "2026-11-29";

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AssistantStoryWorkspacePolicy {
    pub story_id: String,
    pub target_instance_id: String,
    pub cwd_folder_id: String,
    pub runtime_cwd: String,
    pub revision: u64,
}

pub(crate) fn assistant_story_policy_unavailable(_error: impl std::fmt::Display) -> ProviderError {
    ProviderError::new(
        "ASSISTANT_STORY_POLICY_UNAVAILABLE",
        "Assistant workspace policy could not be resolved.",
        503,
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum AssistantStoryExecutionPolicy {
    NotAssistant,
    Assistant(AssistantStoryWorkspacePolicy),
}

pub(crate) fn apply_assistant_story_create_policy(
    input: &mut AiSessionCreateInput,
    policy: &AssistantStoryWorkspacePolicy,
) -> Result<(), ProviderError> {
    if input.git_selection.is_some() || input.workspace_selection.is_some() {
        return Err(ProviderError::new(
            "ASSISTANT_STORY_WORKTREE_UNSUPPORTED",
            "Assistant AI Sessions cannot select a worktree workspace.",
            409,
        ));
    }
    if input
        .cwd_folder_id
        .as_deref()
        .is_some_and(|folder_id| folder_id != policy.cwd_folder_id)
    {
        return Err(session_folder_conflict());
    }
    if !same_runtime_path(&input.cwd.path, &policy.runtime_cwd) {
        return Err(session_workspace_conflict());
    }
    input.cwd.path = policy.runtime_cwd.clone();
    input.cwd_folder_id = Some(policy.cwd_folder_id.clone());
    input.git_selection = None;
    input.workspace_selection = None;
    Ok(())
}

pub(crate) fn assert_assistant_story_session_association(
    cwd: Option<&str>,
    cwd_folder_id: Option<&str>,
    policy: &AssistantStoryWorkspacePolicy,
) -> Result<(), ProviderError> {
    if cwd_folder_id != Some(policy.cwd_folder_id.as_str()) {
        return Err(session_folder_conflict());
    }
    if cwd.is_none_or(|cwd| !same_runtime_path(cwd, &policy.runtime_cwd)) {
        return Err(session_workspace_conflict());
    }
    Ok(())
}

pub(crate) fn same_runtime_path(left: &str, right: &str) -> bool {
    normalize_runtime_path(left) == normalize_runtime_path(right)
}

fn normalize_runtime_path(value: &str) -> PathBuf {
    let path = Path::new(value);
    std::fs::canonicalize(path).unwrap_or_else(|_| lexical_normalize(path))
}

fn lexical_normalize(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    normalized.push(component.as_os_str());
                }
            }
            _ => normalized.push(component.as_os_str()),
        }
    }
    normalized
}

fn session_folder_conflict() -> ProviderError {
    ProviderError::new(
        "ASSISTANT_STORY_SESSION_FOLDER_CONFLICT",
        "AI Session working folder does not match the assistant binding.",
        409,
    )
}

fn session_workspace_conflict() -> ProviderError {
    ProviderError::new(
        "ASSISTANT_STORY_SESSION_WORKSPACE_CONFLICT",
        "AI Session working directory does not match the assistant binding.",
        409,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use controlled_instance_ai_session::{AiSessionMessageInput, AiSessionRuntimePathInput};

    fn policy() -> AssistantStoryWorkspacePolicy {
        AssistantStoryWorkspacePolicy {
            story_id: "story_assistant".to_string(),
            target_instance_id: "inst_one".to_string(),
            cwd_folder_id: "folder_assistant".to_string(),
            runtime_cwd: "/runtime/assistant".to_string(),
            revision: 3,
        }
    }

    fn input() -> AiSessionCreateInput {
        AiSessionCreateInput {
            agent: "codex".to_string(),
            cwd: AiSessionRuntimePathInput {
                runtime_path_type: "runtime-path".to_string(),
                path: "/runtime/assistant".to_string(),
            },
            cwd_folder_id: Some("folder_assistant".to_string()),
            git_selection: None,
            workspace_selection: None,
            model_selection: None,
            reasoning_effort: None,
            story_id: Some("story_assistant".to_string()),
            message: AiSessionMessageInput {
                message: "hello".to_string(),
                mode: None,
                client_request_id: Some("request-one".to_string()),
                attachments: Vec::new(),
                references: Vec::new(),
                mentions: Vec::new(),
                permission_mode: None,
            },
        }
    }

    #[test]
    fn binds_matching_session_to_the_authoritative_assistant_workspace() {
        let mut input = input();
        apply_assistant_story_create_policy(&mut input, &policy()).expect("binding");
        assert_eq!(input.cwd.path, "/runtime/assistant");
        assert_eq!(input.cwd_folder_id.as_deref(), Some("folder_assistant"));
    }

    #[test]
    fn rejects_worktree_folder_and_cwd_conflicts() {
        let mut worktree = input();
        worktree.workspace_selection = Some(serde_json::json!({
            "type": "current-folder",
            "branch": "main"
        }));
        assert_eq!(
            apply_assistant_story_create_policy(&mut worktree, &policy())
                .expect_err("worktree")
                .code,
            "ASSISTANT_STORY_WORKTREE_UNSUPPORTED"
        );

        let mut folder = input();
        folder.cwd_folder_id = Some("folder_other".to_string());
        assert_eq!(
            apply_assistant_story_create_policy(&mut folder, &policy())
                .expect_err("folder")
                .code,
            "ASSISTANT_STORY_SESSION_FOLDER_CONFLICT"
        );

        let mut cwd = input();
        cwd.cwd.path = "/runtime/other".to_string();
        assert_eq!(
            apply_assistant_story_create_policy(&mut cwd, &policy())
                .expect_err("cwd")
                .code,
            "ASSISTANT_STORY_SESSION_WORKSPACE_CONFLICT"
        );
    }

    #[test]
    fn runs_the_shared_node_rust_assistant_policy_parity_fixture() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../test/fixtures/assistant-story-session-policy-parity.json"
        ))
        .expect("fixture");
        let policy: AssistantStoryWorkspacePolicy =
            serde_json::from_value(fixture["policy"].clone()).expect("policy fixture");

        for scenario in fixture["createCases"].as_array().expect("create cases") {
            let name = scenario["name"].as_str().expect("scenario name");
            let mut input: AiSessionCreateInput =
                serde_json::from_value(scenario["input"].clone()).expect("create input");
            let expected = &scenario["expected"];
            let result = apply_assistant_story_create_policy(&mut input, &policy);
            if expected["ok"].as_bool() == Some(true) {
                result.unwrap_or_else(|error| panic!("{name}: {error:?}"));
                assert_eq!(input.cwd.path, expected["cwd"].as_str().expect("cwd"));
                assert_eq!(
                    input.cwd_folder_id.as_deref(),
                    expected["cwdFolderId"].as_str()
                );
                assert!(input.git_selection.is_none());
                assert!(input.workspace_selection.is_none());
            } else {
                let error = result.expect_err(name);
                assert_eq!(
                    error.code,
                    expected["code"].as_str().expect("code"),
                    "{name}"
                );
                assert_eq!(
                    error.status_code,
                    expected["statusCode"].as_u64().expect("status") as u16,
                    "{name}"
                );
            }
        }

        for scenario in fixture["associationCases"]
            .as_array()
            .expect("association cases")
        {
            let name = scenario["name"].as_str().expect("scenario name");
            let expected = &scenario["expected"];
            let input = &scenario["input"];
            let result = assert_assistant_story_session_association(
                input["cwd"].as_str(),
                input["cwdFolderId"].as_str(),
                &policy,
            );
            if expected["ok"].as_bool() == Some(true) {
                result.unwrap_or_else(|error| panic!("{name}: {error:?}"));
            } else {
                let error = result.expect_err(name);
                assert_eq!(
                    error.code,
                    expected["code"].as_str().expect("code"),
                    "{name}"
                );
                assert_eq!(
                    error.status_code,
                    expected["statusCode"].as_u64().expect("status") as u16,
                    "{name}"
                );
            }
        }

        let unavailable = assistant_story_policy_unavailable("upstream unavailable");
        assert_eq!(
            unavailable.code,
            fixture["policyUnavailable"]["code"]
                .as_str()
                .expect("unavailable code")
        );
        assert_eq!(
            unavailable.status_code,
            fixture["policyUnavailable"]["statusCode"]
                .as_u64()
                .expect("unavailable status") as u16
        );
        assert_eq!(
            unavailable.message,
            fixture["policyUnavailable"]["message"]
                .as_str()
                .expect("message")
        );
    }

    #[test]
    fn existing_session_association_requires_the_bound_folder_and_cwd() {
        assert!(assert_assistant_story_session_association(
            Some("/runtime/assistant"),
            Some("folder_assistant"),
            &policy()
        )
        .is_ok());
        assert_eq!(
            assert_assistant_story_session_association(
                Some("/runtime/assistant"),
                Some("folder_other"),
                &policy()
            )
            .expect_err("folder")
            .code,
            "ASSISTANT_STORY_SESSION_FOLDER_CONFLICT"
        );
        assert_eq!(
            assert_assistant_story_session_association(None, Some("folder_assistant"), &policy())
                .expect_err("cwd")
                .code,
            "ASSISTANT_STORY_SESSION_WORKSPACE_CONFLICT"
        );
    }
}
