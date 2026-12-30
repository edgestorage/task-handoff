use crate::{
    state::AppState,
    story_tools::{InstanceToolPolicy, StoryToolError},
};
use controlled_instance_ai_session::AiSession;
use controlled_instance_protocol::AiSessionAgentToolName;
use serde::{Deserialize, Deserializer};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::LazyLock;
use uuid::Uuid;

fn task_handoff_mcp_instructions(policy: &InstanceToolPolicy) -> String {
    let mut instructions = String::from(concat!(
    "Use only the tools granted to this Session. The runtime supplies caller identity. Respect approval requests.\n\n",
    "Story tools manage documents, inspect related Sessions and request human decisions. Run a preset Action once or schedule recurring runs with story_set_automation. Use agent_run for a delegated result.\n\n",
    ));
    if policy.allows(AiSessionAgentToolName::SetSessionTrigger) {
        instructions.push_str("Use set_session_trigger to resume this Session after an event or a wait of unknown duration. Prefer events over polling. Continue independent work or end the turn while waiting.\n\n");
    }
    instructions.push_str(if policy.allows(AiSessionAgentToolName::ThctlInstanceConnection) {
        "Use browser_cdp_access for the embedded browser and thctl_instance_connection for Control Plane access."
    } else {
        "Use browser_cdp_access for the embedded browser."
    });
    instructions
}

pub(crate) const TH_MINI_APP_MCP_INSTRUCTIONS: &str = "TH Apps (TH应用) are interactive apps on this TaskHandoff instance. No Story is required. Use list to find an app, describe to inspect its tools and input schemas, then call to run a declared tool. Use present to show a Widget in this AI Session without running a tool, and close to dismiss it. Use create with a project containing thapp.json. Previews are temporary by default. Set retention to saved or use save to keep an app. Use fork for independent customizations. To edit a managed app, use checkout, edit the project, then use update with the current revision. Use debug_access for Electron debugging when available.";

static TOOL_DEFINITIONS: LazyLock<Vec<Value>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("story_agent_tool_definitions.json"))
        .expect("the MCP tool definitions are valid JSON")
});

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentToolInvocationInput {
    pub provider: String,
    pub provider_session_id: String,
    pub tool: AiSessionAgentToolName,
    #[serde(default)]
    pub arguments: Value,
    #[serde(default, deserialize_with = "deserialize_present_option")]
    pub call_id: Option<String>,
}

impl AgentToolInvocationInput {
    pub fn call_id(&self) -> Option<&str> {
        self.call_id.as_deref().map(str::trim)
    }
}

pub async fn invoke_for_provider_session(
    state: &AppState,
    invocation: StoryToolInvocation<'_>,
) -> Result<Value, StoryToolError> {
    let StoryToolInvocation {
        provider,
        provider_session_id,
        tool,
        arguments,
        call_id,
    } = invocation;
    validate_provider_session_id(provider_session_id)?;
    if provider != "codex" && provider != "opencode" {
        return Err(invalid_request("provider must be codex or opencode."));
    }
    let session = state
        .ai_sessions
        .get_by_provider_session_id(provider, provider_session_id)
        .ok_or_else(|| {
            StoryToolError::new(
                "AI_SESSION_NOT_FOUND",
                "AI Session was not found for the Story tool call.",
                404,
            )
        })?;
    invoke_for_session(
        state,
        &session,
        StoryToolInvocation {
            provider,
            provider_session_id,
            tool,
            arguments,
            call_id,
        },
    )
    .await
}

async fn invoke_for_session(
    state: &AppState,
    session: &AiSession,
    invocation: StoryToolInvocation<'_>,
) -> Result<Value, StoryToolError> {
    let StoryToolInvocation {
        provider,
        provider_session_id,
        tool,
        arguments,
        call_id,
    } = invocation;
    if InstanceToolPolicy::controls(tool)
        && !state.story_tools.instance_tool_policy().await.allows(tool)
    {
        return Err(StoryToolError::new(
            "AGENT_TOOL_DISABLED",
            "Agent tool is disabled for this instance.",
            403,
        ));
    }
    if tool == AiSessionAgentToolName::SendNotification {
        let call_id = call_id
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| {
                StoryToolError::new(
                    "NOTIFICATION_IDENTITY_REQUIRED",
                    "Notification requires a provider-owned call identity.",
                    400,
                )
            })?;
        let request_id = invocation_request_id(provider, provider_session_id, Some(call_id));
        state
            .story_tools
            .send_notification(session, arguments, &request_id)
            .await
    } else if tool == AiSessionAgentToolName::ListSessionTriggers {
        crate::session_trigger_agent_tools::list_session_triggers(state, session)
    } else if tool == AiSessionAgentToolName::SetSessionTrigger {
        let request_id = invocation_request_id(provider, provider_session_id, call_id);
        crate::session_trigger_agent_tools::set_session_trigger(
            state,
            session,
            arguments,
            &request_id,
        )
        .await
    } else if tool == AiSessionAgentToolName::RemoveSessionTrigger {
        crate::session_trigger_agent_tools::remove_session_trigger(state, session, arguments)
    } else if tool.is_browser() {
        let request_id = invocation_request_id(provider, provider_session_id, call_id);
        crate::browser_agent_tools::invoke(state, session, tool, arguments, &request_id).await
    } else if tool == AiSessionAgentToolName::ThctlInstanceConnection {
        let input: crate::thctl_instance_agent_tools::ThctlInstanceConnectionToolInput =
            serde_json::from_value(arguments).map_err(|error| {
                invalid_request(&format!(
                    "The thctl_instance_connection arguments are invalid: {error}"
                ))
            })?;
        let pending = state.internal_triggers.begin(session);
        let waiting = state
            .thctl_instance_connections
            .authorized_connections()
            .is_empty();
        let mut output = state
            .thctl_instance_agent_tools
            .connection(&session.id, input)
            .await;
        let connected = output["connections"].as_array().is_some_and(|connections| {
            connections
                .iter()
                .any(|entry| entry["state"] == "connected")
        });
        if waiting
            && !state.is_draining()
            && (output["status"] == "pending" || (output["status"] == "granted" && !connected))
        {
            if let (Some(pending), Some(request_ref)) = (pending, output["requestRef"].as_str()) {
                if pending.arm_thctl(
                    state.ai_session_controller.clone(),
                    state.thctl_instance_connections.clone(),
                    request_ref.to_string(),
                ) {
                    output["message"] = Value::String("End this turn and tell the user you are waiting for the thctl connection. This session will resume automatically once approved and connected. Do not poll or request access again.".to_string());
                }
            }
        }
        Ok(output)
    } else if tool == AiSessionAgentToolName::AgentRun {
        let request_id = invocation_request_id(provider, provider_session_id, call_id);
        let member = state
            .agent_run_bindings
            .get_by_session(&session.id)
            .map(|binding| (binding.run_id, binding.member_id));
        state
            .story_tools
            .invoke_agent_run(session, arguments, &request_id, member)
            .await
    } else if tool.is_th_mini_app() {
        state
            .story_tools
            .invoke_th_mini_app_tool(session, tool, arguments)
            .await
    } else {
        state
            .story_tools
            .invoke_story_tool(session, tool, arguments)
            .await
    }
}

pub struct StoryToolInvocation<'a> {
    pub provider: &'a str,
    pub provider_session_id: &'a str,
    pub tool: AiSessionAgentToolName,
    pub arguments: Value,
    pub call_id: Option<&'a str>,
}

pub fn invocation_request_id(
    provider: &str,
    provider_session_id: &str,
    call_id: Option<&str>,
) -> String {
    let identity = call_id
        .map(ToString::to_string)
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let source = serde_json::to_vec(&json!([provider, provider_session_id, identity]))
        .expect("the MCP invocation identity is JSON serializable");
    format!("agent_tool_{}", hex::encode(Sha256::digest(source)))
}

pub fn required_thread_id_for(
    tool: AiSessionAgentToolName,
    meta: Option<&Value>,
) -> Result<&str, StoryToolError> {
    meta.and_then(Value::as_object)
        .and_then(|meta| meta.get("threadId"))
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            let target = if tool == AiSessionAgentToolName::AgentRun {
                "Agent"
            } else if tool.is_th_mini_app() {
                "TH App"
            } else if tool == AiSessionAgentToolName::SendNotification {
                "notification"
            } else if tool.is_browser() {
                "Browser"
            } else if tool.is_thctl_instance() {
                "instance thctl"
            } else if tool.is_session_trigger() {
                "Session trigger"
            } else {
                "Story"
            };
            StoryToolError::new(
                "AI_SESSION_IDENTITY_REQUIRED",
                format!("Codex did not provide a thread identity for the {target} tool call."),
                400,
            )
        })
}

pub fn optional_call_id(meta: Option<&Value>) -> Option<&str> {
    let meta = meta?.as_object()?;
    ["toolCallId", "callId"]
        .into_iter()
        .find_map(|key| meta.get(key).and_then(Value::as_str))
        .filter(|value| !value.is_empty())
}

#[cfg(test)]
pub fn tool_definitions() -> Vec<Value> {
    TOOL_DEFINITIONS.clone()
}

#[derive(Clone, Copy)]
pub(crate) enum AgentMcpServer {
    TaskHandoff,
    MiniApp { debug_enabled: bool },
}

impl AgentMcpServer {
    pub fn info(
        self,
        policy: &crate::story_tools::InstanceToolPolicy,
    ) -> (&'static str, Option<String>) {
        match self {
            Self::TaskHandoff => ("task-handoff", Some(task_handoff_mcp_instructions(policy))),
            Self::MiniApp { .. } => (
                "th-app",
                policy
                    .mini_apps_enabled()
                    .then(|| TH_MINI_APP_MCP_INSTRUCTIONS.to_string()),
            ),
        }
    }

    fn exposed_name(self, tool: AiSessionAgentToolName) -> Option<&'static str> {
        match self {
            Self::TaskHandoff => (!tool.is_th_mini_app()).then_some(tool.as_str()),
            Self::MiniApp {
                debug_enabled: false,
            } if tool == AiSessionAgentToolName::ThMiniAppDebugAccess => None,
            Self::MiniApp { .. } => tool.th_app_mcp_name(),
        }
    }

    pub fn tool(self, name: &str) -> Option<AiSessionAgentToolName> {
        AiSessionAgentToolName::ALL
            .iter()
            .copied()
            .find(|tool| self.exposed_name(*tool) == Some(name))
    }

    pub fn tools(self, policy: &crate::story_tools::InstanceToolPolicy) -> Vec<Value> {
        TOOL_DEFINITIONS
            .iter()
            .filter_map(|definition| {
                let tool = definition["name"].as_str()?.parse().ok()?;
                let name = self.exposed_name(tool)?;
                if !policy.allows(tool) {
                    return None;
                }
                let mut exposed = definition.clone();
                exposed["name"] = json!(name);
                Some(exposed)
            })
            .collect()
    }
}

pub fn normalize_mini_app_arguments(tool: AiSessionAgentToolName, mut input: Value) -> Value {
    if !tool.is_th_mini_app() {
        return input;
    }
    if input.is_null() {
        input = json!({});
    }
    let Some(fields) = input.as_object_mut() else {
        return input;
    };
    let schema = tool_schema(tool.as_str(), "inputSchema").expect("registered TH App input");
    let properties = schema["properties"]
        .as_object()
        .expect("TH App input fields");
    fields.retain(|name, _| properties.contains_key(name));
    for (name, property) in properties {
        if let Some(default) = property.get("default") {
            fields.entry(name).or_insert_with(|| default.clone());
        }
    }
    input
}

pub fn validate_tool_arguments(name: &str, arguments: &Value) -> Result<(), String> {
    let schema = tool_schema(name, "inputSchema")?;
    let validator = jsonschema::validator_for(schema).map_err(|error| error.to_string())?;
    validator
        .validate(arguments)
        .map_err(|error| error.to_string())
}

pub fn validate_tool_output(name: &str, output: &Value) -> Result<(), String> {
    let schema = tool_schema(name, "outputSchema")?;
    let validator = jsonschema::validator_for(schema).map_err(|error| error.to_string())?;
    validator
        .validate(output)
        .map_err(|error| error.to_string())
}

fn tool_schema<'a>(name: &str, key: &str) -> Result<&'a Value, String> {
    let definition = TOOL_DEFINITIONS
        .iter()
        .find(|definition| definition.get("name").and_then(Value::as_str) == Some(name))
        .ok_or_else(|| format!("Tool {name} not found"))?;
    definition
        .get(key)
        .ok_or_else(|| format!("Tool {name} has no {key}"))
}

fn validate_provider_session_id(value: &str) -> Result<(), StoryToolError> {
    if value.is_empty() || value.chars().count() > 240 {
        return Err(invalid_request(
            "providerSessionId must contain between 1 and 240 characters.",
        ));
    }
    Ok(())
}

fn invalid_request(message: &str) -> StoryToolError {
    StoryToolError::new("STORY_TOOL_FAILED", message, 400)
}

fn deserialize_present_option<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    let value = Value::deserialize(deserializer)?;
    if value.is_null() {
        return Err(serde::de::Error::custom("expected a value, not null"));
    }
    T::deserialize(value)
        .map(Some)
        .map_err(serde::de::Error::custom)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_id_matches_the_node_identity_contract() {
        assert_eq!(
            invocation_request_id("codex", "thread-1", Some("call-1")),
            format!(
                "agent_tool_{}",
                hex::encode(Sha256::digest(b"[\"codex\",\"thread-1\",\"call-1\"]"))
            )
        );
    }

    #[test]
    fn tool_catalog_covers_every_wire_name_without_session_identity_fields() {
        let definitions = tool_definitions();
        assert_eq!(definitions.len(), AiSessionAgentToolName::ALL.len());
        for definition in definitions {
            let properties = definition["inputSchema"]["properties"]
                .as_object()
                .expect("properties");
            assert_eq!(definition["execution"]["taskSupport"], "forbidden");
            assert!(definition["outputSchema"]["properties"].is_object());
            if !matches!(
                definition["name"].as_str(),
                Some("th_mini_app_create" | "th_mini_app_update")
            ) {
                assert!(!properties.contains_key("storyId"));
            }
            assert!(!properties.contains_key("providerSessionId"));
            assert!(
                !properties.contains_key("clientRequestId") || definition["name"] != "agent_run"
            );
        }
    }

    #[test]
    fn th_mini_app_debug_tool_is_removed_when_the_debug_domain_is_disabled() {
        let policy = crate::story_tools::InstanceToolPolicy::from_response(json!({
            "enabledTools": AiSessionAgentToolName::ALL
        }));
        let server = AgentMcpServer::MiniApp {
            debug_enabled: false,
        };
        assert!(server.tool("debug_access").is_none());
        assert!(server.tool("th_mini_app_list").is_none());
        assert_eq!(
            server.tool("list"),
            Some(AiSessionAgentToolName::ThMiniAppList)
        );
        let hidden = server.tools(&policy);
        assert!(hidden
            .iter()
            .all(|definition| definition["name"] != "debug_access"));
        let shown = AgentMcpServer::MiniApp {
            debug_enabled: true,
        }
        .tools(&policy);
        assert_eq!(hidden.len(), shown.len() - 1);
        assert!(shown
            .iter()
            .any(|definition| definition["name"] == "debug_access"));
        assert_eq!(
            shown.len(),
            controlled_instance_protocol::TH_MINI_APP_AGENT_TOOL_NAMES.len()
        );
        assert_eq!(
            shown.len() + AgentMcpServer::TaskHandoff.tools(&policy).len(),
            AiSessionAgentToolName::ALL.len()
        );
    }

    #[test]
    fn browser_cdp_access_output_exposes_the_relative_expiry_hint() {
        let definition = tool_definitions()
            .into_iter()
            .find(|definition| definition["name"] == "browser_cdp_access")
            .expect("browser tool definition");
        assert!(definition["outputSchema"]["properties"]
            .get("expiresInSeconds")
            .is_some());
        assert!(validate_tool_output(
            "browser_cdp_access",
            &json!({
                "status": "granted",
                "httpEndpoint": "http://127.0.0.1:19001",
                "token": "cdp_token_1",
                "expiresAt": "2030-01-01T00:00:00.000Z",
                "expiresInSeconds": 28_800,
                "protocolVersion": "2026-11-23"
            })
        )
        .is_ok());
    }

    #[test]
    fn th_mini_app_forwarding_uses_only_declared_fields_and_preserves_nested_arguments() {
        for (tool, input, expected) in [
            (
                AiSessionAgentToolName::ThMiniAppList,
                Value::Null,
                json!({"page":1,"pageSize":20}),
            ),
            (
                AiSessionAgentToolName::ThMiniAppClose,
                json!({"sessionId":"forged"}),
                json!({}),
            ),
            (
                AiSessionAgentToolName::ThMiniAppDescribe,
                json!({"appId":"app"}),
                json!({"appId":"app"}),
            ),
            (
                AiSessionAgentToolName::ThMiniAppPresent,
                json!({"appId":"app"}),
                json!({"appId":"app"}),
            ),
            (
                AiSessionAgentToolName::ThMiniAppCall,
                json!({"appId":"app","name":"write","mode":"read"}),
                json!({"appId":"app","name":"write","arguments":{}}),
            ),
            (
                AiSessionAgentToolName::ThMiniAppCall,
                json!({"appId":"app","name":"write","arguments":{"mode":"edit"}}),
                json!({"appId":"app","name":"write","arguments":{"mode":"edit"}}),
            ),
        ] {
            let forwarded = normalize_mini_app_arguments(tool, input);
            assert_eq!(forwarded, expected);
            validate_tool_arguments(tool.as_str(), &forwarded).unwrap();
        }
    }

    #[test]
    fn th_mini_app_tools_expose_optional_story_binding_metadata() {
        assert!(validate_tool_arguments(
            "th_mini_app_create",
            &json!({ "projectPath": "/workspace/app", "storyId": "story_1" })
        )
        .is_ok());
        assert!(validate_tool_arguments(
            "th_mini_app_update",
            &json!({
                "appId": "th_mini_app_1",
                "expectedRevision": 1,
                "projectPath": "/workspace/app",
                "storyId": null
            })
        )
        .is_ok());
        assert!(validate_tool_arguments(
            "th_mini_app_update",
            &json!({
                "appId": "th_mini_app_1",
                "expectedRevision": 1,
                "projectPath": "/workspace/app",
                "frontendPath": "/workspace/app/frontend"
            })
        )
        .is_err());
    }

    #[test]
    fn th_mini_app_debug_tool_uses_only_model_owned_request_fields() {
        assert!(validate_tool_arguments(
            "th_mini_app_debug_access",
            &json!({ "appId": "th_mini_app_1", "expectedRevision": 3 })
        )
        .is_ok());
        assert!(validate_tool_arguments(
            "th_mini_app_debug_access",
            &json!({ "requestRef": "debug_request_1" })
        )
        .is_ok());
        for forged in [
            json!({ "instanceId": "instance_1" }),
            json!({
                "appId": "th_mini_app_1",
                "expectedRevision": 3,
                "providerSessionId": "session_1"
            }),
            json!({ "requestRef": "debug_request_1", "appId": "th_mini_app_1" }),
        ] {
            assert!(
                validate_tool_arguments("th_mini_app_debug_access", &forged).is_err(),
                "{forged}"
            );
        }
        assert!(validate_tool_output(
            "th_mini_app_debug_access",
            &json!({
                "status": "ready",
                "requestRef": "debug_request_1",
                "debugSessionRef": "debug_session_1",
                "targetRef": "debug_target_1",
                "appId": "th_mini_app_1",
                "revision": 3,
                "cdpWebSocketUrl": "wss://control-plane.example.com/debug/cdp/target_1",
                "token": "cdp_token_1",
                "expiresAt": "2026-11-29T12:10:00.000Z",
                "protocolVersion": "2026-11-29",
                "profile": "th-mini-app-cdp@1"
            })
        )
        .is_ok());
        assert!(validate_tool_output(
            "th_mini_app_debug_access",
            &json!({
                "status": "pending",
                "requestRef": "debug_request_1",
                "expiresAt": "2026-11-29T12:01:00.000Z",
                "message": "Waiting for an Electron debug host."
            })
        )
        .is_ok());
    }

    #[test]
    fn body_parser_ignores_cross_boundary_fields() {
        let invocation = serde_json::from_value::<AgentToolInvocationInput>(json!({
            "provider": "opencode",
            "providerSessionId": "session-1",
            "tool": "story_list_content",
            "arguments": {},
            "storyId": "story-1"
        }))
        .expect("unknown fields are ignored");
        assert_eq!(invocation.provider, "opencode");
        assert!(invocation
            .arguments
            .as_object()
            .expect("arguments")
            .is_empty());
    }

    #[test]
    fn session_trigger_tools_do_not_accept_model_owned_target_identity() {
        assert!(validate_tool_arguments("list_session_triggers", &json!({})).is_ok());
        assert!(validate_tool_arguments(
            "set_session_trigger",
            &json!({
                "name": "Follow up",
                "source": { "type": "schedule", "scheduleKind": "interval", "intervalMs": 60000 },
                "action": { "promptTemplate": "Continue" },
                "maxRuns": 1
            })
        )
        .is_ok());
        assert!(validate_tool_arguments(
            "set_session_trigger",
            &json!({
                "name": "Forged target",
                "source": { "type": "schedule", "scheduleKind": "interval", "intervalMs": 60000 },
                "action": { "promptTemplate": "Continue" },
                "target": { "type": "ai-session", "aiSessionId": "ses_forged" }
            })
        )
        .is_err());
        assert!(validate_tool_output(
            "set_session_trigger",
            &json!({
                "created": false,
                "updated": true,
                "settled": true,
                "sessionTriggerId": "stg_0000000000001",
                "revision": 1
            })
        )
        .is_ok());
        assert!(validate_tool_arguments(
            "set_session_trigger",
            &json!({ "sessionTriggerId": "stg_0000000000001", "name": "Edited" })
        )
        .is_ok());
        assert!(validate_tool_arguments(
            "remove_session_trigger",
            &json!({ "sessionTriggerId": "stg_0000000000001" })
        )
        .is_ok());
        assert!(validate_tool_arguments(
            "remove_session_trigger",
            &json!({ "sessionTriggerId": "stg_0000000000001", "target": { "type": "ai-session", "aiSessionId": "ses_forged" } })
        )
        .is_err());
        assert!(validate_tool_output(
            "remove_session_trigger",
            &json!({
                "removed": false,
                "absent": true,
                "sessionTriggerId": "stg_0000000000001",
                "revision": 1
            })
        )
        .is_ok());
    }

    #[test]
    fn codex_identity_comes_only_from_trusted_thread_metadata() {
        let meta = json!({
            "threadId": "thread-1",
            "sessionId": "forged-session",
            "toolCallId": "call-1"
        });
        assert_eq!(
            required_thread_id_for(AiSessionAgentToolName::StoryListContent, Some(&meta))
                .expect("Codex thread identity"),
            "thread-1"
        );
        assert_eq!(optional_call_id(Some(&meta)), Some("call-1"));
        let error =
            required_thread_id_for(AiSessionAgentToolName::StoryListContent, Some(&json!({})))
                .expect_err("missing identity must fail");
        assert_eq!(error.code, "AI_SESSION_IDENTITY_REQUIRED");
    }

    #[test]
    fn opencode_body_identity_is_forwarded_without_becoming_a_model_argument() {
        let invocation: AgentToolInvocationInput = serde_json::from_value(json!({
            "provider": "opencode",
            "providerSessionId": "ses_opencode_1",
            "tool": "story_list_content",
            "arguments": {},
            "callId": "call-1"
        }))
        .expect("OpenCode plugin invocation");
        assert_eq!(invocation.provider, "opencode");
        assert_eq!(invocation.provider_session_id, "ses_opencode_1");
        assert_eq!(invocation.call_id(), Some("call-1"));
    }

    #[test]
    fn automation_writes_require_either_a_creation_or_a_versioned_patch() {
        let tool = "story_set_automation";
        let mut create = json!({
            "actionId":"action_1", "schedule":{"scheduleKind":"interval","intervalMs":60000}
        });
        assert!(validate_tool_arguments(tool, &create).is_ok());
        create["automationId"] = json!("automation_1");
        assert!(validate_tool_arguments(tool, &create).is_err());
        let mut patch = json!({
            "automationId":"automation_1", "expectedUpdatedAt":"2026-09-19T00:00:00.000Z"
        });
        assert!(validate_tool_arguments(tool, &patch).is_err());
        patch["enabled"] = json!(false);
        assert!(validate_tool_arguments(tool, &patch).is_ok());
    }

    #[test]
    fn read_only_annotations_match_the_node_catalog() {
        let read_only = tool_definitions()
            .into_iter()
            .filter(|tool| tool["annotations"]["readOnlyHint"] == true)
            .filter_map(|tool| tool["name"].as_str().map(ToString::to_string))
            .collect::<Vec<_>>();
        assert_eq!(
            read_only,
            vec![
                "story_list_content",
                "story_list_actions",
                "story_list_automations",
                "story_list_automation_runs",
                "story_list_ai_sessions",
                "story_get_ai_session",
                "story_get_ai_session_turn",
                "th_mini_app_list",
                "th_mini_app_describe",
                "list_session_triggers",
            ]
        );
    }

    #[test]
    fn delete_content_tool_matches_the_provider_wire_schema() {
        assert!(validate_tool_arguments(
            "story_delete_content",
            &json!({
                "storyPath": "notes/release.md",
                "expectedRevision": "a".repeat(64)
            })
        )
        .is_ok());
        assert!(validate_tool_arguments(
            "story_delete_content",
            &json!({ "storyPath": "notes/release.md" })
        )
        .is_ok());
        assert!(validate_tool_output("story_delete_content", &json!({ "deleted": true })).is_ok());
        assert!(validate_tool_arguments(
            "story_delete_content",
            &json!({ "storyPath": "notes/release.md", "storyId": "story_1" })
        )
        .is_err());
    }
}
